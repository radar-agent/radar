// Tickets: the unit of work humans and agents share.
//
// Stored lifecycle:  backlog -> todo -> in_progress -> review -> done,  cancelled from any open state.
// Derived, never stored:
//   blocked  - an open ticket it depends on (a `blocks` edge into it) isn't done or cancelled yet
//   ready    - status todo, not blocked, not deferred, no live lease
//   stale    - claimed, but the lease has expired (the worker or conductor died)
// A claim is a lease, not a status: claim() moves todo -> in_progress and records who holds it, until when, and a
// fencing epoch. Every later write from that worker must present the epoch, so a zombie can't overwrite its successor.

import { randomBytes } from "node:crypto";
import { type Actor, type Db, event, tx } from "../data/db.ts";
import {
  listTicketRows,
  openChildIds,
  openSourcesOf,
  type Release,
  readyTicketRows,
  releasesOf,
  repoBranchInfo,
  eventsOf as storedEventsOf,
  searchEvents as storedSearch,
} from "../data/queries/tickets.ts";
import * as prs from "../data/tables/prs.ts";
import * as relations from "../data/tables/relations.ts";
import * as repos from "../data/tables/repos.ts";
import * as streams from "../data/tables/streams.ts";
import * as tickets from "../data/tables/tickets.ts";
import { internalIds } from "../forge/outbound.ts";
import { parseRoute } from "../harness/routes.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";
import { type Unshipped, unshipped, unshippedHelp } from "../pool/ship.ts";
import { roundRan } from "../prs/rounds.ts";
import { clearLive } from "../usage/live-context.ts";
import { loopClaimed, loopOwner } from "./loop.ts";
import { isGated, STAGE, stageOf } from "./stages.ts";
import { noteFromRadar } from "./story-notes.ts";
import { getStream, type StreamTicket, streamOf } from "./streams.ts";

export const STATUSES = ["backlog", "todo", "in_progress", "review", "done", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];
export const TYPES = ["task", "bug", "epic", "chore"] as const;
export type TicketType = (typeof TYPES)[number];
export const RELATIONS = ["blocks", "parent_of", "related", "discovered_from", "duplicates", "supersedes"] as const;
export type RelationKind = (typeof RELATIONS)[number];
/** Edges whose source must close before the target is ready; cycle-checked on insert. */
const BLOCKING: RelationKind[] = ["blocks"];
/** Edges that form a hierarchy; also cycle-checked. */
const ACYCLIC: RelationKind[] = ["blocks", "parent_of"];

/** Allowed manual transitions. Claim (todo -> in_progress) and release (in_progress -> todo) have their own calls. */
export const TRANSITIONS: Record<Status, Status[]> = {
  backlog: ["todo", "cancelled"],
  todo: ["backlog", "done", "cancelled"],
  in_progress: ["review", "done", "cancelled"],
  review: ["todo", "done", "cancelled"],
  done: ["todo"],
  cancelled: ["todo"],
};

export type Acceptance = { text: string; done: boolean };

export type Ticket = {
  id: string;
  title: string;
  type: TicketType;
  status: Status;
  priority: number;
  repo: string | null;
  base: string | null;
  /** pr | local, or null for its epic's, stream's or repo's (src/pool/repos.ts landing). */
  land?: string | null;
  /** The stream it's put in by hand; null: whichever matches it (src/tasks/streams.ts streamOf). */
  stream?: string | null;
  /** A route (`claude:opus`, `pi:openrouter/…`) this ticket runs on instead of its role's (src/harness/routes.ts). */
  model?: string | null;
  /** The role it names, for its own stage; null: whichever runs the stage (src/tasks/stage-roles.ts). */
  role: string | null;
  /** What it was filed as (src/tasks/stages.ts STAGE): null for its own work, build in a repo or research outside one. */
  stage?: string | null;
  branch: string | null;
  brief: string;
  handoff: string;
  acceptance: Acceptance[];
  labels: string[];
  assignee: string | null;
  claimed_by: string | null;
  claim_epoch: number;
  lease_expires_at: number | null;
  attempts: number;
  last_error: string | null;
  defer_until: number | null;
  close_reason: string | null;
  /** How the last worker's run ended (OUTCOMES), when it said. */
  outcome?: string | null;
  /** Risk and effort as set (src/tasks/risk.ts riskOf gives what it runs at). */
  risk?: string | null;
  effort?: string | null;
  effort_why?: string | null;
  /** The machine its last run started on; placement tries it first (src/machines/machines.ts). */
  last_machine?: string | null;
  /** The trunk its worker may land other branches onto and fast-forward to the remote (radar trunk assign). */
  owns_trunk?: string | null;
  /** Why it waits in backlog (what it's waiting on), as whoever put it there said. */
  backlog_why?: string | null;
  /** 1 while the run that holds it waits for a worker (`wantWorker`); a claim clears it. */
  wants_worker?: number;
  created_by: string;
  created_at: number;
  updated_at: number;
};

export class TicketError extends Error {
  override name = "TicketError";
}

function checkStream(db: Db, name: string): void {
  if (!streams.exists(db, { name })) throw new TicketError(`no stream named ${name} (radar stream)`);
}

function newId(db: Db): string {
  for (;;) {
    const id = `rd-${randomBytes(4).readUInt32BE(0).toString(36).padStart(6, "0").slice(-6)}`;
    if (!tickets.exists(db, { id })) return id;
  }
}

/** A ticket to file. Left out (undefined), `repo`, `stream` and `base` take the defaults of where it's filed
 *  (ticketDefaults); null says none. */
export type NewTicket = {
  title: string;
  type?: TicketType;
  status?: "backlog" | "todo";
  priority?: number;
  repo?: string | null;
  base?: string | null;
  land?: "pr" | "local" | null;
  stream?: string | null;
  model?: string | null;
  role?: string | null;
  /** What it's filed as (src/tasks/stages.ts STAGE); null for its own work. */
  stage?: string | null;
  brief?: string;
  acceptance?: string[];
  labels?: string[];
  assignee?: string | null;
  /** Tickets this one waits on. */
  blockedBy?: string[];
  parent?: string | null;
  /** The ticket whose work turned this one up. */
  discoveredFrom?: string | null;
  /** Why it waits in backlog. The lead must give one to file there. */
  backlogWhy?: string | null;
  /** The fields ticketDefaults filled in, and where each came from (recorded with its `created` event). */
  defaults?: Record<string, string>;
};

/** A ticket's `model` is a route; a bad one is refused when it's set, not when a worker would start. */
function checkModel(m: string): void {
  try {
    parseRoute(m);
  } catch (e) {
    throw new TicketError((e as Error).message);
  }
}

/** Who may put work on the queue (create a ticket in todo, or move one there): the person, the lead, and Radar itself
 *  (its PR rounds, step-backs and retries). Other agents propose: what they file lands in the backlog, labelled
 *  `proposed` and assigned to the lead, who queues it or not. */
export const canQueue = (actor: Actor) => !actor.startsWith("agent:") || actor === "agent:lead";
export const PROPOSED = "proposed";
/** The lead, however its command is recorded: `agent:lead`, or `human:<user> via lead` (src/cli/context.ts actorOf). */
export const isLead = (actor: string) => actor === "agent:lead" || / via lead$/.test(actor);

/** The lead's planned work goes to todo, chained with blockers where order matters; backlog, where nothing starts,
 *  needs a reason (docs/plans/driving.md). Enforced here, not only in the lead's prompt. */
export const LEAD_BACKLOG_NEEDS_WHY =
  'a ticket you file goes to todo (order it with --blocked-by; it starts once its blockers are done). Backlog is for work that waits on something: say what with --backlog --why "…"';

/** Why an epic can't be queued: it's a container, and its children are the work. */
export const epicNotWork = (id: string) =>
  `${id} is an epic: a container, not work, so it stays in backlog and never starts; queue its children instead (radar status <child> todo)`;

/** A ticket not filed yet, as streamOf reads it. */
export const unfiled = (t: NewTicket): StreamTicket => ({
  id: "",
  title: t.title,
  labels: t.labels ?? [],
  base: t.base ?? null,
  repo: t.repo ?? null,
  stream: t.stream ?? null,
  parent: t.parent ?? null,
});

/** The defaults a new ticket takes from where it's filed, for each field its filer left out: every path that files
 *  one (radar new, proposals, follow-ups, plan passes, flows, Radar's own) gets them here, in createTicket.
 *  - repo: a follow-up (discoveredFrom) with no role is in its source's repo: work a worker turns up is usually code
 *    in the repo it's working in;
 *  - stream: a follow-up that matches no stream of its own joins its source's (kept as its `stream`);
 *  - base: a ticket in a repo, in a stream with a default base, starts from it.
 *  A field given, null included, is kept; `defaults` says where each one filled in came from. Applying it twice
 *  changes nothing. */
export function ticketDefaults(db: Db, t: NewTicket): NewTicket {
  const out = { ...t };
  const from: Record<string, string> = { ...t.defaults };
  const source = t.discoveredFrom ? getTicket(db, t.discoveredFrom) : null;
  if (out.repo === undefined) {
    out.repo = source && out.role == null ? source.repo : null;
    if (out.repo) from.repo = `ticket ${source?.id}`;
  }
  if (out.stream === undefined) {
    const own = streamOf(db, unfiled({ ...out, stream: null })).stream;
    out.stream = !own && source ? streamOf(db, source).stream : null;
    if (out.stream) from.stream = `ticket ${source?.id}`;
  }
  if (out.base == null && out.repo) {
    const s = streamOf(db, unfiled(out)).stream;
    const base = s ? getStream(db, s)?.default_base : null;
    out.base = base ?? null;
    if (base) from.base = `stream ${s}`;
  }
  return Object.keys(from).length ? { ...out, defaults: from } : out;
}

/** The base a stream gives a ticket that joins it (its default base), or null. */
const streamBase = (db: Db, t: StreamTicket): string | null => {
  const s = streamOf(db, t).stream;
  return s ? (getStream(db, s)?.default_base ?? null) : null;
};

export function createTicket(db: Db, actor: Actor, filed: NewTicket): Ticket {
  let t = ticketDefaults(db, filed);
  // An epic is a container, not work: it lives in backlog, whatever status it's filed with.
  if (t.type === "epic") t = { ...t, status: "backlog" };
  if (!canQueue(actor) && (t.status ?? "todo") === "todo")
    t = { ...t, status: "backlog", labels: [...new Set([...(t.labels ?? []), PROPOSED])], assignee: t.assignee ?? "lead" };
  if (isLead(actor) && t.status === "backlog" && t.type !== "epic" && !t.backlogWhy?.trim()) throw new TicketError(LEAD_BACKLOG_NEEDS_WHY);
  if (!t.title.trim()) throw new TicketError("a ticket needs a title");
  const priority = t.priority ?? 2;
  if (!Number.isInteger(priority) || priority < 0 || priority > 4) throw new TicketError("priority is 0..4");
  if (t.land != null && t.land !== "pr" && t.land !== "local") throw new TicketError("land is pr or local");
  if (t.model) checkModel(t.model);
  if (t.repo && !repos.exists(db, { name: t.repo })) throw new TicketError(`no repo named ${t.repo} (radar repo add)`);
  if (t.stream) checkStream(db, t.stream);
  return tx(db, () => {
    const id = newId(db);
    const now = nowMs();
    tickets.insert(db, {
      id,
      title: t.title.trim(),
      type: t.type ?? "task",
      status: t.status ?? "todo",
      priority,
      repo: t.repo ?? null,
      base: t.base ?? null,
      land: t.land ?? null,
      stream: t.stream ?? null,
      model: t.model ?? null,
      role: t.role ?? null,
      stage: t.stage ?? null,
      brief: t.brief ?? "",
      acceptance: (t.acceptance ?? []).map((text) => ({ text, done: false })),
      labels: t.labels ?? [],
      assignee: t.assignee ?? null,
      backlog_why: t.status === "backlog" ? t.backlogWhy?.trim() || null : null,
      created_by: actor,
      created_at: now,
      updated_at: now,
    });
    event(db, actor, "created", id, {
      title: t.title,
      status: t.status ?? "todo",
      priority,
      ...(t.status === "backlog" && t.backlogWhy?.trim() ? { why: t.backlogWhy.trim() } : {}),
      ...(t.defaults ? { defaults: t.defaults } : {}),
    });
    for (const b of t.blockedBy ?? []) relateIn(db, actor, b, id, "blocks");
    if (t.parent) relateIn(db, actor, t.parent, id, "parent_of");
    if (t.discoveredFrom) relateIn(db, actor, t.discoveredFrom, id, "discovered_from");
    return mustGet(db, id);
  });
}

export function getTicket(db: Db, id: string): Ticket | null {
  return tickets.get(db, id) ?? null;
}

export function mustGet(db: Db, id: string): Ticket {
  const t = getTicket(db, id);
  if (!t) throw new TicketError(`no ticket ${id}`);
  return t;
}

export function listTickets(db: Db, o: { status?: Status[]; repo?: string } = {}): Ticket[] {
  return listTicketRows(db, o);
}

/** The tickets an epic holds (its parent_of edges), open or not. */
export const childIdsOf = (db: Db, id: string): string[] => relations.list(db, { src: id, kind: "parent_of" }).map((r) => r.dst);

/** Open tickets that block `id` (its unresolved blockers). */
export function blockersOf(db: Db, id: string): Ticket[] {
  return openSourcesOf(db, id, BLOCKING);
}

/** Tickets ready to start, best first: priority, then how many open tickets each unblocks, then age. */
export function readyTickets(db: Db, now = nowMs(), o: { repo?: string } = {}): Ticket[] {
  return readyTicketRows(db, now, o.repo ?? null);
}

/** Moves `id` to `to` along an allowed transition. Closing a parent with open children is refused. A claimed
 * (in_progress) ticket is refused: it holds a checkout, so it's handed back with release() (`radar done`), which
 * saves its work and frees the slot. Moving a parked ticket from backlog to todo resets its attempts. */
export function setStatus(db: Db, actor: Actor, id: string, to: Status, o: StatusOpts = {}): Ticket {
  return tx(db, () => setStatusIn(db, actor, id, to, o));
}

/** `merged`: the ticket's work is merged (its PR merged), so it closes as done from backlog too. `toLead`: a ticket in
 *  review goes to the backlog for the lead to decide (its merged PR's base build failed). `unshipped`: why it closes
 *  as done though commits of its own never shipped (src/pool/ship.ts); without it, that's refused. `run`: the run whose
 *  node moved it (core/ticket-status, the review gate), kept on the event. */
export type StatusOpts = { reason?: string; merged?: boolean; toLead?: boolean; unshipped?: string; run?: string };

/** Where a ticket a run holds (in_progress, no worker on it) may go: anywhere but back into a claim. */
const HELD_TRANSITIONS: Status[] = ["review", "done", "cancelled", "backlog", "todo"];

/** Whether a run holds the ticket with no worker on it: in_progress, unclaimed. */
export const runHeld = (t: { status: string; claimed_by?: string | null }): boolean => t.status === "in_progress" && !t.claimed_by;

/** Whether a worker is on the ticket now (a live claim): what "running" means, whoever holds the ticket. */
export const working = (t: { status: string; claimed_by?: string | null }): boolean => t.status === "in_progress" && Boolean(t.claimed_by);

/** Whether the ticket waits for a worker: queued (todo), or its run asked for one (`wantWorker`). */
export const waitsForWorker = (t: { status: string; claimed_by?: string | null; wants_worker?: number }): boolean =>
  t.status === "todo" || (runHeld(t) && Boolean(t.wants_worker));

/** Outcomes the lead decides on before anything else happens to the ticket (src/tasks/proposals.ts). */
export const PROPOSALS: readonly string[] = ["already-done", "propose"];
type HandedBack = Pick<Ticket, "status" | "outcome">;
/** Whether it's a worker's proposal waiting on the lead's decision. */
export const isProposal = (t: HandedBack): boolean => t.status === "review" && PROPOSALS.includes(t.outcome ?? "");
/** Whether its worker stopped to ask, and waits for the answers. */
export const isAsking = (t: HandedBack): boolean => t.status === "review" && t.outcome === "asked";
/** Outcomes that leave a ticket to someone else's decision or answer: until it's in, nothing queues the ticket again or
 *  closes it. */
export const UNDECIDED: readonly string[] = ["asked", ...PROPOSALS];
export const awaitsDecision = (t: HandedBack): boolean => t.status === "review" && UNDECIDED.includes(t.outcome ?? "");

function setStatusIn(db: Db, actor: Actor, id: string, to: Status, o: StatusOpts = {}): Ticket {
  const t = mustGet(db, id);
  if (t.status === to) return t;
  const held = runHeld(t);
  if (t.status === "in_progress" && !held)
    throw new TicketError(`${id} is in progress (claimed by ${t.claimed_by}); hand it back with: radar done ${id} --status ${to}`);
  // An epic never leaves backlog to be worked, so it closes from there.
  const epicCloses = t.type === "epic" && t.status === "backlog" && to === "done";
  const mergedCloses = o.merged === true && t.status === "backlog" && to === "done";
  const leadDecides = o.toLead === true && t.status === "review" && to === "backlog";
  const allowed = held ? HELD_TRANSITIONS : TRANSITIONS[t.status];
  if (!allowed.includes(to) && !epicCloses && !mergedCloses && !leadDecides)
    throw new TicketError(`${id} can't go from ${t.status} to ${to} (allowed: ${allowed.join(", ")})`);
  let left: Unshipped | null = null;
  if (to === "done") {
    const open = openChildIds(db, id);
    if (open.length) throw new TicketError(`${id} has open children: ${open.join(", ")}`);
    // Done means its work shipped: every path that closes a ticket meets this one check (src/pool/ship.ts).
    left = o.merged ? null : unshipped(db, t);
    if (left && !o.unshipped?.trim()) throw new TicketError(unshippedHelp(id, left));
  }
  if (to === "todo" && t.type === "epic") throw new TicketError(epicNotWork(id));
  if (to === "todo" && !canQueue(actor))
    throw new TicketError(
      `only the lead or the person puts work on the queue: say in your handoff why ${id} should run, and the lead decides`,
    );
  const closing = to === "done" || to === "cancelled";
  // Unparking is a fresh start: attempts from zero and the last error cleared (it stays in the events), since the
  // inbox and the lead's "parked" key on it.
  const unpark = t.status === "backlog" && to === "todo";
  // A queued proposal runs like any other ticket.
  if (to === "todo" && t.labels.includes(PROPOSED))
    tickets.unpropose(
      db,
      id,
      t.labels.filter((l) => l !== PROPOSED),
    );
  // Into backlog, the reason is why it waits there (the parked-planned-work news keys on it: src/tasks/drive.ts).
  tickets.setStatusRow(db, id, {
    status: to,
    now: nowMs(),
    closeReason: closing ? (o.reason ?? null) : null,
    unpark,
    backlogWhy: to === "backlog" ? o.reason?.trim() || null : null,
  });
  event(db, actor, "status", id, {
    from: t.status,
    to,
    reason: o.reason,
    ...(o.run ? { run: o.run } : {}),
    ...(o.merged ? { merged: true } : {}),
    ...(left ? { unshipped: o.unshipped?.trim(), commits: left.commits.length } : {}),
  });
  if (closing && t.stage === STAGE.stepback) releaseStepBackTarget(db, actor, t, to, o.reason);
  return mustGet(db, id);
}

/** The ticket a review step-back is about (its `ticket:<id>` label, src/review/gate.ts), or null. */
export function stepBackTarget(t: Pick<Ticket, "stage" | "labels">): string | null {
  if (t.stage !== STAGE.stepback) return null;
  return t.labels.find((l) => l.startsWith("ticket:"))?.slice(7) || null;
}

/** The PR a PR step-back is about (the follower files it with a `pr:<key>` label: src/prs/stepback.ts), or null. */
export function stepBackPr(t: Pick<Ticket, "stage" | "labels">): string | null {
  if (t.stage !== STAGE.stepback) return null;
  return t.labels.find((l) => l.startsWith("pr:"))?.slice(3) || null;
}

/** Whether `t` is parked in backlog waiting on the step-back `stepback` (the gate parks it so: src/conductor/worker.ts). */
export const waitsOnStepBack = (t: Pick<Ticket, "status" | "backlog_why">, stepback: string) =>
  t.status === "backlog" && (t.backlog_why ?? "").includes(`step-back ${stepback}`);

/** A step-back that closes, by any path (a proposal decided, the inbox, a plain status change), is its decision: the
 *  target it parked goes back on the queue, with the step-back's handoff when it's done, the reason when cancelled. A
 *  PR's step-back parks nothing (the follower's rounds wait on it): the note goes on the PR's own ticket, which the next
 *  round reads. */
function releaseStepBackTarget(db: Db, actor: Actor, s: Ticket, to: Status, reason?: string): void {
  const pr = stepBackPr(s);
  const own = pr ? prs.get(db, pr)?.ticket : null;
  const id = pr ? own : stepBackTarget(s);
  const t = id ? getTicket(db, id) : null;
  if (!t || (pr ? t.status === "done" || t.status === "cancelled" : !waitsOnStepBack(t, s.id))) return;
  const note =
    to === "done"
      ? `## Step-back ${s.id} decided${reason ? ` (${reason})` : ""}\n${s.handoff.trim() || "(it left no handoff)"}`
      : `## Step-back ${s.id} ${to}${reason ? `: ${reason}` : ""}\nCarry on from ${pr ? "what the PR needs now" : "the last review's findings"}.`;
  tickets.patch(db, t.id, { handoff: [t.handoff.trim(), note].filter(Boolean).join("\n\n"), updated_at: nowMs() });
  event(db, actor, "stepback_decided", t.id, { stepback: s.id, to });
  noteFromRadar(
    db,
    t.id,
    "stepback",
    to === "done"
      ? [
          "A step-back looked again at the approach, and decided:",
          "",
          ...(s.handoff.trim() || "(it left no account)").slice(0, 2000).split("\n"),
        ]
      : [`A step-back was ${to === "cancelled" ? "cancelled" : to}${reason ? `: ${reason}` : ""}; the work carries on from where it was.`],
  );
  if (pr) return;
  setStatusIn(db, canQueue(actor) ? actor : "radar", t.id, "todo", { reason: `step-back ${s.id} ${to === "done" ? "decided" : to}` });
}

/** The fields a patch may change. Everything else is either set by the system (claims, attempts, timestamps) or
 * fixed once set (`branch`, at the first claim). */
export type TicketPatch = Partial<{
  title: string;
  type: TicketType;
  status: Status;
  priority: number;
  repo: string | null;
  base: string | null;
  land: "pr" | "local" | null;
  stream: string | null;
  model: string | null;
  role: string | null;
  brief: string;
  handoff: string;
  acceptance: Acceptance[];
  labels: string[];
  assignee: string | null;
  defer_until: number | null;
}>;

export const PATCHABLE: (keyof TicketPatch)[] = [
  "title",
  "type",
  "status",
  "priority",
  "repo",
  "base",
  "land",
  "stream",
  "model",
  "role",
  "brief",
  "handoff",
  "acceptance",
  "labels",
  "assignee",
  "defer_until",
];

/** Changes the ticket's fields in `patch` in one transaction and records one `updated` event with each field's old
 * and new value. `status` follows the same rules as setStatus. `repo` and `base` can change only before the ticket's
 * branch exists (its first claim). */
export function patchTicket(
  db: Db,
  actor: Actor,
  id: string,
  patch: TicketPatch,
  o: Pick<StatusOpts, "reason" | "unshipped"> = {},
): Ticket {
  const was = getTicket(db, id);
  if (was?.branch && "base" in patch && patch.base !== was.base) baseMovable(db, was, patch.base ?? null);
  return tx(db, () => {
    const t = mustGet(db, id);
    for (const k of Object.keys(patch))
      if (!PATCHABLE.includes(k as keyof TicketPatch)) throw new TicketError(`can't change ticket field ${k}`);
    const { status, ...fields } = patch;
    if (fields.title !== undefined && !fields.title.trim()) throw new TicketError("title can't be empty");
    if (fields.type !== undefined && !TYPES.includes(fields.type)) throw new TicketError(`type is one of ${TYPES.join(", ")}`);
    if (
      fields.type === "epic" &&
      t.type !== "epic" &&
      (status ?? t.status) !== "backlog" &&
      !["done", "cancelled"].includes(status ?? t.status)
    )
      throw new TicketError(
        `an epic lives in backlog and never starts: move ${id} to backlog with it (--status backlog), or file its work as children`,
      );
    if (fields.priority !== undefined && (!Number.isInteger(fields.priority) || fields.priority < 0 || fields.priority > 4))
      throw new TicketError("priority is 0..4");
    if (fields.model) checkModel(fields.model);
    if (fields.land !== undefined && fields.land !== null && fields.land !== "pr" && fields.land !== "local")
      throw new TicketError("land is pr or local (empty: its epic's, stream's or repo's)");
    if (fields.stream) checkStream(db, fields.stream);
    // Put in a stream by hand before it starts: it takes the stream's default base, unless it has a base of its own
    // (one it took as a default from the stream it was in isn't its own).
    if (fields.stream && fields.stream !== t.stream && !t.branch && !("base" in fields) && ("repo" in fields ? fields.repo : t.repo)) {
      const was = streamBase(db, t);
      if (t.base === null || t.base === was) fields.base = streamBase(db, { ...t, stream: fields.stream, base: null });
    }
    if (t.branch && "repo" in fields && fields.repo !== t.repo)
      throw new TicketError(`${id} already has branch ${t.branch} in ${t.repo}; its repo is fixed`);
    if (fields.repo && !repos.exists(db, { name: fields.repo })) throw new TicketError(`no repo named ${fields.repo}`);
    if (
      fields.acceptance !== undefined &&
      !(Array.isArray(fields.acceptance) && fields.acceptance.every((a) => a && typeof a.text === "string" && typeof a.done === "boolean"))
    )
      throw new TicketError("acceptance is a list of {text, done}");
    if (fields.labels !== undefined && !(Array.isArray(fields.labels) && fields.labels.every((l) => typeof l === "string")))
      throw new TicketError("labels is a list of strings");
    if (fields.defer_until !== undefined && fields.defer_until !== null && !Number.isInteger(fields.defer_until))
      throw new TicketError("defer_until is a timestamp (ms) or null");
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [k, v] of Object.entries(fields)) {
      const old = t[k as keyof Ticket];
      if (JSON.stringify(old) !== JSON.stringify(v)) changes[k] = [old, v];
    }
    if (Object.keys(changes).length) {
      // A field given as undefined is set NULL.
      const set: Record<string, unknown> = {};
      for (const k of Object.keys(changes)) {
        const v = (fields as Record<string, unknown>)[k];
        set[k] = v === undefined ? null : typeof v === "string" && k === "title" ? v.trim() : v;
      }
      tickets.patch(db, id, { ...(set as tickets.TicketPatch), updated_at: nowMs() });
      event(db, actor, "updated", id, { changes });
    }
    if (status !== undefined && status !== t.status) setStatusIn(db, actor, id, status, o);
    return mustGet(db, id);
  });
}

/** Deletes a ticket that never started: it and its relations go; its events stay (the log is append-only). A
 * ticket that was ever claimed has a branch and history, so it's refused: cancel it instead. */
export function deleteTicket(db: Db, actor: Actor, id: string): Ticket {
  return tx(db, () => {
    const t = mustGet(db, id);
    if (t.claim_epoch > 0 || t.branch)
      throw new TicketError(
        `${id} has been worked on (branch ${t.branch ?? "-"}); cancel it instead: radar patch ticket ${id} --status cancelled`,
      );
    relations.removeAllOf(db, id);
    tickets.remove(db, id);
    event(db, actor, "deleted", id, { ticket: t });
    return t;
  });
}

export function relate(db: Db, actor: Actor, src: string, dst: string, kind: RelationKind): void {
  tx(db, () => relateIn(db, actor, src, dst, kind));
}

function relateIn(db: Db, actor: Actor, src: string, dst: string, kind: RelationKind): void {
  if (!RELATIONS.includes(kind)) throw new TicketError(`unknown relation ${kind} (${RELATIONS.join(", ")})`);
  mustGet(db, src);
  mustGet(db, dst);
  if (src === dst) throw new TicketError(`${src} can't relate to itself`);
  if (ACYCLIC.includes(kind) && reaches(db, dst, src, kind)) throw new TicketError(`${src} ${kind} ${dst} would make a cycle`);
  relations.insert(db, { src, dst, kind, created_by: actor, created_at: nowMs() }, { or: "ignore" });
  event(db, actor, "relation_added", dst, { src, dst, kind });
}

export function unrelate(db: Db, actor: Actor, src: string, dst: string, kind: RelationKind): void {
  tx(db, () => {
    if (relations.remove(db, { src, dst, kind })) event(db, actor, "relation_removed", dst, { src, dst, kind });
  });
}

/** Whether `from` reaches `to` along `kind` edges (recursive CTE). */
function reaches(db: Db, from: string, to: string, kind: RelationKind): boolean {
  return relations.reaches(db, from, kind, to);
}

export type Relation = { src: string; dst: string; kind: RelationKind };

export function relationsOf(db: Db, id: string): Relation[] {
  return relations.edgesOf(db, id) as Relation[];
}

export type Claim = { ticket: Ticket; epoch: number };

const FILLER = new Set([
  "a",
  "an",
  "the",
  "of",
  "to",
  "into",
  "in",
  "on",
  "for",
  "and",
  "or",
  "with",
  "from",
  "by",
  "at",
  "as",
  "is",
  "it",
  "its",
]);

/** A new ticket's branch: a few words of its title (`radar/hoist-acme-forms`), with no internal id (Radar's ids stay
 *  inside Radar: docs/plans/trackers.md). Radar finds a ticket by the branch it stored, never by parsing the name. A
 *  name already `taken` gets `-2`, `-3`. A title with no usable words: `radar/change`. */
export function branchName(prefix: string, title: string, taken: (name: string) => boolean = () => false): string {
  const words = title
    .toLowerCase()
    .replace(/^[a-z]+(\([^)]*\))?!?:\s*/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w))
    // "Ask for a reason" would read as an id (ask-reason) to the push guard (src/forge/outbound.ts), which refuses it.
    .filter((w, i, all) => !(/^(rd|ask|f)$/.test(w) && /^[a-z0-9]{6}$/.test(all[i + 1] ?? "")));
  let slug = "";
  for (const w of words.slice(0, 5)) {
    if (slug && slug.length + 1 + w.length > 40) break;
    slug = slug ? `${slug}-${w}` : w.slice(0, 40);
  }
  const name = `${prefix}${slug || "change"}`;
  if (!taken(name)) return name;
  for (let n = 2; ; n++) if (!taken(`${name}-${n}`)) return `${name}-${n}`;
}

/** Whether a branch name is in use: another ticket's, or a branch in the repo's clone or on its remotes. */
function branchTaken(db: Db, repoPath: string | null, name: string): boolean {
  if (tickets.exists(db, { branch: name })) return true;
  if (!repoPath) return false;
  const refs = run("git", ["-C", repoPath, "for-each-ref", "--format=%(refname)", `refs/heads/${name}`, `refs/remotes/*/${name}`]);
  return refs.ok && refs.stdout.trim() !== "";
}

/** Whether a ticket that has its branch may take `base` as its base: what its branch sits on, where it lands and what
 *  its PR targets, so a ticket filed with the wrong one can be put right. Never while it runs (its worker works from
 *  the old one), and only to a branch the repo has. */
function baseMovable(db: Db, t: Ticket, base: string | null): void {
  if (t.status === "in_progress") throw new TicketError(`${t.id} is running on ${t.branch}: change its base once it's handed back`);
  const path = t.repo ? repoBranchInfo(db, t.repo)?.path : undefined;
  if (!base || !path) return;
  const has = (ref: string) => run("git", ["-C", path, "rev-parse", "--verify", "--quiet", ref], { timeoutMs: 30_000 }).ok;
  if (!has(`refs/heads/${base}`) && !run("git", ["-C", path, "for-each-ref", "--count=1", `refs/remotes/*/${base}`]).stdout.trim())
    throw new TicketError(`${t.repo} has no branch ${base}`);
}

/** The branch to push ticket `t` from `cwd`: its own, unless its name carries one of Radar's ids and `remote` has no
 *  branch of that name, which the push guard (src/forge/outbound.ts) refuses. Such a branch is renamed in git and on
 *  the ticket to a `branchName` one, and tickets stacked on it follow. A branch the remote already has keeps its name. */
export function pushableBranch(db: Db, actor: Actor, t: Ticket, cwd: string, remote: string): string | null {
  const old = t.branch;
  if (!old || !internalIds(old).length) return old;
  const git = (...a: string[]) => run("git", ["-C", cwd, ...a], { timeoutMs: 60_000 });
  if (git("rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${old}`).ok) return old;
  const repo = t.repo ? repoBranchInfo(db, t.repo) : undefined;
  const next = branchName(repo?.branch_prefix ?? "radar/", t.title, (n) => branchTaken(db, repo?.path ?? cwd, n));
  const moved = git("branch", "-m", old, next);
  if (!moved.ok) throw new TicketError(`${t.id}: couldn't rename its branch ${old} to ${next}: ${moved.stderr.trim()}`);
  tx(db, () => {
    tickets.patch(db, t.id, { branch: next, updated_at: nowMs() });
    tickets.patchWhere(db, { base: old, ...(t.repo ? { repo: t.repo } : {}) }, { base: next });
    event(db, actor, "branch_renamed", t.id, { from: old, to: next });
  });
  return next;
}

/** Puts a ticket in its run's hands: in_progress with no worker on it (the conductor assigning it to a workflow). From
 *  todo, the backlog, review or done; a cancelled ticket stays so. */
export function assignToRun(db: Db, actor: Actor, id: string, reason: string): Ticket {
  return tx(db, () => {
    const t = mustGet(db, id);
    if (t.status === "in_progress") return t;
    if (t.status === "cancelled") throw new TicketError(`${id} is cancelled: queue it again first (radar status ${id} todo)`);
    tickets.setStatusRow(db, id, { status: "in_progress", now: nowMs(), closeReason: null, unpark: false, backlogWhy: null });
    event(db, actor, "status", id, { from: t.status, to: "in_progress", reason });
    return mustGet(db, id);
  });
}

/** The run that holds `id` asks for a worker (a round): the conductor claims it as it would a todo ticket. No-op when
 *  a worker is on it, it already waits for one, or no run holds it. */
export function wantWorker(db: Db, actor: Actor, id: string, reason: string): boolean {
  return tx(db, () => {
    const t = mustGet(db, id);
    if (!runHeld(t) || t.wants_worker) return false;
    tickets.patch(db, id, { wants_worker: 1, updated_at: nowMs() });
    event(db, actor, "worker_wanted", id, { reason });
    return true;
  });
}

/** Leases ticket `id` to `worker` until now + `leaseMs`, if it's ready. Atomic: two claimants can't both win. Sets the
 * ticket's branch the first time (`branchName`); it never changes after that, so a retry reuses its own branch. `on`:
 * the connection and configuration its run starts on, named on the `claimed` event so every reader (a hold's probe, the
 * invariants) knows from the claim, before the agent has launched or if it never does. */
export function claim(
  db: Db,
  actor: Actor,
  id: string,
  worker: string,
  leaseMs: number,
  now = nowMs(),
  on?: { account: string; route: string },
): Claim {
  return tx(db, () => {
    const t = mustGet(db, id);
    if (t.status !== "todo" && !(runHeld(t) && t.wants_worker))
      throw new TicketError(`${id} is ${t.status}, not todo${t.status === "in_progress" ? " (nor waiting for a worker)" : ""}`);
    const blockers = blockersOf(db, id);
    if (blockers.length) throw new TicketError(`${id} is blocked by ${blockers.map((b) => b.id).join(", ")}`);
    if (t.defer_until && t.defer_until > now) throw new TicketError(`${id} is deferred`);
    const repo = t.repo ? repoBranchInfo(db, t.repo) : undefined;
    const prefix = repo?.branch_prefix ?? "radar/";
    const branch = t.branch ?? branchName(prefix, t.title, (n) => branchTaken(db, repo?.path ?? null, n));
    if (tickets.claimRow(db, id, worker, now + leaseMs, branch, now) !== 1) throw new TicketError(`${id} is already claimed`);
    const after = mustGet(db, id);
    event(db, actor, "claimed", id, { worker, epoch: after.claim_epoch, until: now + leaseMs, ...(on ?? {}) });
    // A runner of the development loop decides here whether it runs this ticket's loop.
    loopClaimed(db, id);
    return { ticket: after, epoch: after.claim_epoch };
  });
}

/** Throws unless `epoch` is the ticket's live claim (fencing). */
function fence(t: Ticket, epoch: number): void {
  if (t.claim_epoch !== epoch || !t.claimed_by)
    throw new TicketError(
      t.claim_epoch === epoch
        ? `${t.id}: claim epoch ${epoch} was released (it's ${t.status} now); not writing`
        : `${t.id}: claim epoch ${epoch} is stale (current ${t.claim_epoch}); not writing`,
    );
}

export function heartbeat(db: Db, id: string, epoch: number, leaseMs: number, now = nowMs()): void {
  tx(db, () => {
    fence(mustGet(db, id), epoch);
    tickets.patch(db, id, { lease_expires_at: now + leaseMs });
  });
}

export type ReleaseOutcome =
  /** `decide`: for the lead or the person to decide what comes next (a question, a proposal, someone else's hand-back):
   *  it leaves its run's hands for review. Without it, a ticket a run holds stays in_progress for the run's next node. */
  | { to: "review"; handoff?: string; decide?: boolean }
  | { to: "done"; handoff?: string }
  | { to: "cancelled"; handoff?: string }
  /** The work stopped: back to todo. With an error it's a failed attempt, unless the agent was down; `quick` says it
   *  died within seconds having spent nothing. `handedBack`: the run handed work back (the review gate ran on it).
   *  `retryAt`: not before then, whatever else holds (a checkout its branch can't ready yet). `overTime`: its model ran
   *  past its time limit, which counts against the model and not the ticket. */
  | {
      to: "todo";
      handoff?: string;
      error?: string;
      agentDown?: boolean;
      overTime?: boolean;
      quick?: boolean;
      handedBack?: boolean;
      retryAt?: number;
    };

export type RetryPolicy = { maxAttempts: number; retryBaseMs: number };
export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 3, retryBaseMs: 30_000 };

/** Whether every failed attempt behind a ticket's count, back to its first, was a quick death: `releases` newest first
 *  (releasesOf). Such failures say the agent wasn't working, not that the ticket can't be done. */
export function quickFailuresOnly(releases: Release[]): boolean {
  for (const r of releases) {
    const p = r.payload as { error?: string; agentDown?: boolean; attempts?: number };
    if (!p.error || p.agentDown) {
      if (!p.attempts) return true;
      continue;
    }
    if (!r.quick) return false;
    if ((p.attempts ?? 0) <= 1) return true;
  }
  return true;
}

/** Ends a claim. A failed attempt (`todo` with an error) is retried after a doubling delay (`defer_until`); after
 * `maxAttempts` the ticket parks in `backlog` with the error, so nothing retries it until someone looks. Attempts count
 * failed runs in a row: a run that handed work back starts the count over, and failures that were all quick deaths
 * never park the ticket (the connection's hold does the waiting). */
export function release(
  db: Db,
  actor: Actor,
  id: string,
  epoch: number,
  out: ReleaseOutcome,
  policy: RetryPolicy = DEFAULT_RETRY,
  now = nowMs(),
): Ticket {
  return tx(db, () => {
    const t = mustGet(db, id);
    fence(t, epoch);
    // Done means its work shipped (src/pool/ship.ts); finish() sends a run that didn't to review instead.
    const left = out.to === "done" ? unshipped(db, t) : null;
    if (left) throw new TicketError(unshippedHelp(id, left));
    const error = out.to === "todo" ? out.error : undefined;
    // Agent down costs the ticket no attempt; the conductor's hold does the waiting.
    const agentDown = out.to === "todo" && out.agentDown === true;
    const failed = Boolean(error) && !agentDown;
    const handedBack = out.to === "todo" && out.handedBack === true && !error;
    const quick = failed && out.to === "todo" && out.quick === true;
    const quickOnly = quick && (t.attempts === 0 || quickFailuresOnly(releasesOf(db, id, null, policy.maxAttempts * 4)));
    const counted = failed ? t.attempts + 1 : out.to === "todo" && !handedBack ? t.attempts : 0;
    const attempts = quickOnly ? Math.min(counted, Math.max(policy.maxAttempts - 1, 1)) : counted;
    const parked = failed && attempts >= policy.maxAttempts && !quickOnly;
    // A ticket a run holds stays in its hands: the run's nodes read the hand-back and set what comes next. Sent back to
    // the queue by anything but the run's own steps (`handedBack`: their next work node asks), it wants the next worker
    // at once: a failed run, a worker's own hand-back to todo, a stop someone asked for. A hand-back to
    // review stays only where the run reads it without the gate (a PR's round); a gated one that reached review here
    // skipped the gate, so it's the person's.
    const keepsReview = out.to === "review" && !out.decide && !isGated(stageOf(t));
    const held = loopOwner(db, id) !== null && (out.to === "todo" || keepsReview);
    const to: Status = parked ? "backlog" : held ? "in_progress" : out.to;
    const wants = held && !parked && out.to === "todo" && !handedBack;
    const deferUntil =
      failed && !parked ? now + policy.retryBaseMs * 2 ** (attempts - 1) : out.to === "todo" ? (out.retryAt ?? null) : null;
    tickets.releaseRow(db, id, {
      status: to,
      attempts,
      deferUntil,
      lastError: error ?? t.last_error,
      handoff: out.handoff ?? null,
      now,
      wants,
    });
    event(db, actor, "released", id, {
      epoch,
      to,
      // Kept by its run: where the worker handed it, which the run's nodes read.
      ...(held && !parked ? { handed: out.to } : {}),
      attempts,
      parked,
      error,
      retry_at: deferUntil,
      ...(agentDown ? { agentDown } : {}),
      ...(out.to === "todo" && out.overTime ? { overTime: true } : {}),
      ...(quick ? { quick } : {}),
      ...(handedBack ? { handedBack } : {}),
    });
    clearLive(db, id); // the run is over: its live context goes (src/usage/live-context.ts)
    if (!agentDown) {
      // A run of a PR's ticket is a round on that PR; one a script ran may leave guidance waiting for a model's round.
      const handedOver = to === "review" || to === "done" || (held && !wants);
      const again = roundRan(db, actor, id, now, { epoch, failed, handedOver });
      if (again && held && !wants) wantWorker(db, "radar", id, again);
      else if (again && (to === "review" || to === "done")) setStatusIn(db, "radar", id, "todo", { reason: again });
    }
    return mustGet(db, id);
  });
}

/** Tickets whose lease has expired: the holder stopped heart-beating. */
export function staleClaims(db: Db, now = nowMs()): Ticket[] {
  return tickets.staleClaims(db, now);
}

export function setHandoff(db: Db, actor: Actor, id: string, text: string): void {
  tx(db, () => {
    mustGet(db, id);
    tickets.patch(db, id, { handoff: text, updated_at: nowMs() });
    event(db, actor, "handoff", id, { chars: text.length });
  });
}

export function addNote(db: Db, actor: Actor, id: string, text: string): void {
  tx(db, () => {
    mustGet(db, id);
    event(db, actor, "note", id, { text });
  });
}

export type EventRow = { seq: number; ticket: string | null; actor: string; kind: string; payload: string; at: number };

export function eventsOf(db: Db, id: string | null, limit = 200): EventRow[] {
  return storedEventsOf(db, id, limit);
}

/** Events matching every filter given, newest first; the filters apply before the limit. */
export const searchEvents = (db: Db, f: Parameters<typeof storedSearch>[1]): EventRow[] => storedSearch(db, f);
