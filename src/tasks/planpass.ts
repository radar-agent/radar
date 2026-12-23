// Plan passes (docs/plans/driving.md, autonomy 3): when a stream at level 3 or above starves, the conductor files a
// short read-only ticket at the stream-plan stage (the stream-planner role, unless a workflow names another) instead
// of waking the lead. It reads the stream's goal, milestone, recent work and backlog, and hands back a batch as JSON
// in its handoff. Code checks the batch at hand-back (a bad one is refused, so the planner fixes it while it still
// runs) and applies it: backlog tickets and proposals into todo, new tickets filed into the stream, blockers where
// order matters. Nothing here depends on the lead's session.
import { type Db, event, tx } from "../data/db.ts";
import { closedSince, lastEventWith } from "../data/queries/conductor.ts";
import * as prs from "../data/tables/prs.ts";
import * as repos from "../data/tables/repos.ts";
import { internalIds } from "../forge/outbound.ts";
import { nowMs } from "../lib/time.ts";
import { STAGE } from "./stages.ts";
import { parseStory, setStory } from "./story.ts";
import { GENERAL, listStreams, type Stream, streamOf } from "./streams.ts";
import { createTicket, getTicket, listTickets, relate, setStatus, type Ticket } from "./tickets.ts";

export const PLAN_LABEL = "plan-pass";
/** A ticket label naming what its work rolls out with (`release:<name>`): work that ships together shares one, and a
 *  tracker can group it (a milestone). */
export const RELEASE_LABEL = "release:";
/** The most a batch may hold: enough to keep a stream's workers busy, few enough to stay a plan. */
export const MAX_BATCH = 6;
/** Who queues and files a plan pass's batch. */
const ACTOR = "radar";

const streamLabel = (name: string) => `stream:${name}`;
const isPlanPass = (t: Pick<Ticket, "stage" | "labels">) => t.stage === STAGE.streamPlan && t.labels.includes(PLAN_LABEL);
/** The stream a plan pass plans (`general`: General). */
export const planStream = (t: Pick<Ticket, "labels">): string | null =>
  t.labels.find((l) => l.startsWith("stream:"))?.slice("stream:".length) ?? null;
export { isPlanPass };

/** The stream's plan pass that's open (not done or cancelled), or null. */
export function openPlanPass(db: Db, stream: string): Ticket | null {
  return (
    listTickets(db, { status: ["backlog", "todo", "in_progress", "review"] }).find(
      (t) => isPlanPass(t) && t.labels.includes(streamLabel(stream)),
    ) ?? null
  );
}

/** What the stream's last plan pass did: when it was applied, how much it queued, and the stream's state then. */
export function lastPlan(db: Db, stream: string): { at: number; n: number; key: string } | null {
  const r = lastEventWith(db, "plan_applied", "stream", stream);
  if (!r) return null;
  const p = r.payload as { queued?: string[]; created?: string[]; key?: string };
  return { at: r.at, n: (p.queued?.length ?? 0) + (p.created?.length ?? 0), key: String(p.key ?? "") };
}

type Line = Pick<Ticket, "id" | "title" | "priority" | "labels" | "repo" | "brief" | "backlog_why" | "status" | "type">;
const firstLine = (s: string, n = 140) => {
  const l = (s.split("\n").find((x) => x.trim()) ?? "").trim();
  return l.length > n ? `${l.slice(0, n - 1)}…` : l;
};
const entry = (t: Line) =>
  `- ${t.id} P${t.priority} ${t.title}${t.repo ? ` [${t.repo}]` : ""}${t.backlog_why ? ` (waits: ${t.backlog_why})` : ""}${t.brief ? `: ${firstLine(t.brief)}` : ""}`;

/** The tickets of one stream (null: General), by the same rule the conductor uses. */
function ticketsOf(db: Db, stream: string | null, statuses: Ticket["status"][], streams: Stream[]): Ticket[] {
  return listTickets(db, { status: statuses }).filter((t) => streamOf(db, t, streams).stream === stream);
}

/** The repos a stream's work is in: the ones it matches by, else those its open work and backlog name. */
function reposOf(db: Db, s: Stream | null, work: Pick<Ticket, "repo">[]): string[] {
  if (s?.match.repos?.length) return s.match.repos;
  const named = [...new Set(work.map((t) => t.repo).filter((r): r is string => Boolean(r)))];
  return named.length ? named : repos.list(db).map((r) => r.name);
}

/** The open PRs in `names`, newest first. */
const prsOf = (db: Db, names: string[]): prs.PrRow[] =>
  names.length ? prs.list(db, { state: "OPEN", repo: names }, { order: [["number", "desc"]] }) : [];

/** A title's words that say what the work is: lowercased, without tracker keys, short words and filler. */
const FILLER = new Set(["the", "and", "for", "with", "from", "into", "that", "this", "its", "add", "fix", "make", "use", "when", "not"]);
const words = (title: string): Set<string> =>
  new Set(
    title
      .replace(/\b[A-Z][A-Z0-9]*-\d+\b/g, " ")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !FILLER.has(w)),
  );
/** Whether two titles name the same work: at least three of their words shared, and most of either's. */
export function sameWork(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared >= 3 && shared / Math.min(x.size, y.size) >= 0.75;
}

/** The repo a new item of the batch is in: its own (null: none); else the stream's, when it has just one. */
function itemRepo(db: Db, stream: string | null, it: PlanItem): { repo: string | null } | { choose: string[] } {
  if (it.repo !== undefined) return { repo: it.repo };
  const s = stream ? (listStreams(db).find((x) => x.name === stream) ?? null) : null;
  const names = s?.match.repos?.length ? s.match.repos : repos.list(db).map((r) => r.name);
  if (names.length === 1) return { repo: names[0] as string };
  return names.length ? { choose: names } : { repo: null };
}

/** Files the plan pass for a starved stream (`stream` null: General): read-only, at the stream-plan stage, in the
 *  stream so it runs on the stream's own workers. `key` is the stream's state, recorded with what it queues. */
export function filePlanPass(db: Db, s: Stream | null, key: string, now = nowMs()): Ticket {
  const name = s?.name ?? GENERAL;
  const streams = listStreams(db);
  const mine = (st: Ticket["status"][]) => ticketsOf(db, s?.name ?? null, st, streams);
  const work = (t: Ticket) => t.type !== "epic" && !isPlanPass(t);
  const backlog = mine(["backlog"]).filter((t) => work(t) && !t.last_error);
  const planned = backlog.filter((t) => !t.labels.includes("proposed")).sort((a, b) => a.priority - b.priority);
  const proposals = backlog.filter((t) => t.labels.includes("proposed")).sort((a, b) => a.priority - b.priority);
  const open = mine(["todo", "in_progress", "review"]).filter(work);
  const closedIds = new Set(closedSince(db, now - 14 * 86_400_000).map((r) => r.id));
  const done = [...closedIds]
    .map((id) => getTicket(db, id))
    .filter((t): t is Ticket => Boolean(t) && t?.status === "done" && work(t as Ticket))
    .filter((t) => streamOf(db, t, streams).stream === (s?.name ?? null))
    .slice(0, 30);
  const list = (ts: Ticket[], max: number) => [
    ...ts.slice(0, max).map(entry),
    ...(ts.length > max ? [`- …and ${ts.length - max} more (radar list)`] : []),
  ];
  const openPrs = prsOf(db, reposOf(db, s, [...open, ...backlog]));
  const label = s ? `stream ${name}` : "General (the work no stream matches)";
  const brief = [
    `${label} has had nothing ready or running for a while. Plan its next batch: what should run now, in what order.`,
    "",
    s?.goal ? `Goal: ${s.goal}` : "Goal: none set.",
    s?.milestone ? `Milestone: ${s.milestone}${s.done_when ? ` (done when: ${s.done_when})` : ""}` : "Milestone: none set.",
    `Repos: ${
      repos
        .list(db)
        .map((r) => r.name)
        .join(", ") || "(none)"
    }`,
    "",
    `Open now (todo, running, in review: ${open.length}):`,
    ...(open.length ? list(open, 30) : ["- (none)"]),
    "",
    `Planned work in backlog (${planned.length}), filed by Radar or the person:`,
    ...(planned.length ? list(planned, 60) : ["- (none)"]),
    "",
    `Proposals in backlog (${proposals.length}), filed by workers:`,
    ...(proposals.length ? list(proposals, 40) : ["- (none)"]),
    "",
    `Done in the last two weeks (${done.length}):`,
    ...(done.length ? done.map((t) => `- ${t.id} ${t.title}`) : ["- (none)"]),
    "",
    `Open pull requests in its repos (${openPrs.length}), whoever opened them: work these cover is taken`,
    ...(openPrs.length ? openPrs.slice(0, 40).map((p) => `- ${p.key} ${p.title}`) : ["- (none)"]),
    ...(openPrs.length > 40 ? [`- …and ${openPrs.length - 40} more (radar pr list)`] : []),
  ].join("\n");
  return tx(db, () => {
    const t = createTicket(db, ACTOR, {
      title: `Plan next: ${s ? `stream ${name}` : "General"}`,
      stage: STAGE.streamPlan,
      status: "todo",
      priority: 1,
      stream: s?.name ?? null,
      labels: [PLAN_LABEL, streamLabel(name)],
      brief,
    });
    event(db, ACTOR, "plan_filed", t.id, { stream: name, key });
    return t;
  });
}

/** One item of a batch: a ticket already filed (`id`), or a new one (`title`…, with `key` for others to wait on). */
export type PlanItem = {
  id?: string;
  key?: string;
  title?: string;
  brief?: string;
  repo?: string | null;
  role?: string | null;
  priority?: number;
  acceptance?: string[];
  /** A new item's story for people, as markdown (src/tasks/story.ts parseStory): a summary, then ## Why, ## Context,
   *  ## Scope… */
  story?: string;
  after?: string[];
  /** How a new item differs from open or recent work whose title reads the same. */
  differs?: string;
  /** What a new item rolls out with, in a few plain words: items that ship together share one (RELEASE_LABEL). */
  release?: string;
};
export type Plan = { why: string; batch: PlanItem[] };

export class PlanError extends Error {}

const FORMAT =
  'put one ```json block in your handoff: {"why": "…", "batch": [{"id": "rd-…"}, {"key": "a", "title": "…", "brief": "…", "repo": "…", "after": ["rd-…"]}]}';

/** The batch a plan pass handed back: the last ```json block in its handoff (or the whole handoff, when it's JSON). */
export function parsePlan(handoff: string): Plan {
  const blocks = [...handoff.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1] as string);
  const text = blocks.at(-1) ?? handoff;
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch (e) {
    throw new PlanError(`the plan isn't JSON (${(e as Error).message}): ${FORMAT}`);
  }
  const p = j as Partial<Plan>;
  if (!p || typeof p !== "object" || !Array.isArray(p.batch)) throw new PlanError(`the plan has no "batch" list: ${FORMAT}`);
  if (typeof p.why !== "string" || !p.why.trim()) throw new PlanError('say why this batch, now, in "why"');
  return { why: p.why.trim(), batch: p.batch as PlanItem[] };
}

/** Open work (any stream), open PRs in the stream's repos and the stream's work done in the last two weeks whose title
 *  reads like `title`. */
function duplicates(db: Db, stream: string | null, streams: Stream[], title: string, now = nowMs()): string[] {
  const open = listTickets(db, { status: ["backlog", "todo", "in_progress", "review"] }).filter((t) => !isPlanPass(t));
  const done = closedSince(db, now - 14 * 86_400_000)
    .map((r) => getTicket(db, r.id))
    .filter((t): t is Ticket => t?.status === "done" && streamOf(db, t, streams).stream === stream);
  const s = stream ? (streams.find((x) => x.name === stream) ?? null) : null;
  return [
    ...open.filter((t) => sameWork(title, t.title)).map((t) => `${t.id} (${t.status}): ${t.title}`),
    ...prsOf(db, reposOf(db, s, open))
      .filter((p) => sameWork(title, p.title))
      .map((p) => `${p.key} (open PR): ${p.title}`),
    ...done.filter((t) => sameWork(title, t.title)).map((t) => `${t.id} (done lately): ${t.title}`),
  ];
}

/** What a batch would do, checked against the database, or why it can't: every problem at once, so one fix does. */
function check(db: Db, stream: string | null, plan: Plan): { problems: string[]; refs: Map<string, string | null> } {
  const problems: string[] = [];
  const streams = listStreams(db);
  const refs = new Map<string, string | null>(); // a key or id the batch names → the ticket id (null: new, not yet filed)
  if (plan.batch.length > MAX_BATCH) problems.push(`a batch is at most ${MAX_BATCH} items; this one has ${plan.batch.length}`);
  plan.batch.forEach((it, i) => {
    const at = `item ${i + 1}`;
    if (it.id && it.title) problems.push(`${at}: give an "id" (a ticket already filed) or a "title" (a new one), not both`);
    else if (it.id) {
      const t = getTicket(db, it.id);
      if (!t) problems.push(`${at}: no ticket ${it.id}`);
      else if (t.status !== "backlog")
        problems.push(`${at}: ${it.id} is ${t.status}; only backlog tickets go into a batch (todo ones run already)`);
      else if (t.type === "epic") problems.push(`${at}: ${it.id} is an epic; queue its children`);
      else if (t.last_error)
        problems.push(`${at}: ${it.id} was parked after failing (${firstLine(t.last_error, 80)}); leave it to the lead`);
      else if (streamOf(db, t, streams).stream !== stream)
        problems.push(`${at}: ${it.id} isn't in ${stream ? `stream ${stream}` : "General"}`);
      if (refs.has(it.id)) problems.push(`${at}: ${it.id} is in the batch twice`);
      refs.set(it.id, it.id);
    } else if (it.title?.trim()) {
      if (!it.brief?.trim()) problems.push(`${at}: a new ticket needs a "brief" a worker can act on alone`);
      if (it.repo && !repos.exists(db, { name: it.repo })) problems.push(`${at}: no repo named ${it.repo}`);
      const where = itemRepo(db, stream, it);
      if ("choose" in where)
        problems.push(`${at}: say which repo it's in ("repo": one of ${where.choose.join(", ")}), or "repo": null for work outside one`);
      if (it.story?.trim())
        try {
          parseStory(it.story);
        } catch (e) {
          problems.push(`${at}: ${(e as Error).message}`);
        }
      const ids = internalIds([it.title, it.brief, it.story, it.release, ...(it.acceptance ?? [])].join("\n"));
      if (ids.length)
        problems.push(
          `${at}: ${ids.join(", ")} ${ids.length === 1 ? "is a Radar id" : "are Radar ids"}, which never go into the tracker issue and PR filed from it: name the report, file, PR or issue instead, and use "after" for order`,
        );
      if (!it.differs?.trim()) {
        const same = duplicates(db, stream, streams, it.title as string);
        if (same.length)
          problems.push(
            `${at}: it reads like ${same.slice(0, 3).join("; ")}. Leave it out if that covers it, or say how it differs in "differs"`,
          );
      }
      if (it.release !== undefined && (typeof it.release !== "string" || !it.release.trim() || it.release.length > 80))
        problems.push(`${at}: "release" is a short name for what it rolls out with, up to 80 characters`);
      if (it.priority !== undefined && !(Number.isInteger(it.priority) && it.priority >= 0 && it.priority <= 4))
        problems.push(`${at}: priority is 0..4`);
      if (it.key) {
        if (refs.has(it.key)) problems.push(`${at}: the key ${it.key} is used twice`);
        refs.set(it.key, null);
      }
    } else problems.push(`${at}: give an "id" or a "title"`);
    for (const a of it.after ?? []) {
      if (refs.has(a) && a !== it.id && a !== it.key) continue;
      const t = getTicket(db, a);
      if (!t || t.status === "done" || t.status === "cancelled")
        problems.push(`${at}: "after" names ${a}, which is neither an earlier item of the batch nor an open ticket`);
    }
  });
  return { problems, refs };
}

/** Checks a plan pass's batch; null when it can be applied, else what's wrong, for the planner to fix. */
export function planProblem(db: Db, t: Ticket, handoff: string): string | null {
  try {
    const plan = parsePlan(handoff);
    const stream = planStream(t);
    const { problems } = check(db, stream === GENERAL ? null : stream, plan);
    return problems.length ? `the batch can't be applied: ${problems.join("; ")}. ${FORMAT}` : null;
  } catch (e) {
    if (e instanceof PlanError) return e.message;
    throw e;
  }
}

/** Applies a checked batch for plan pass `t`: each item in order, its blockers first. Returns what it queued and filed. */
export function applyPlan(db: Db, t: Ticket, handoff: string, key: string): { queued: string[]; created: string[]; why: string } {
  const plan = parsePlan(handoff);
  const name = planStream(t) ?? GENERAL;
  const stream = name === GENERAL ? null : name;
  const { problems, refs } = check(db, stream, plan);
  if (problems.length) throw new PlanError(problems.join("; "));
  return tx(db, () => {
    const queued: string[] = [];
    const created: string[] = [];
    const resolve = (a: string) => refs.get(a) ?? a;
    for (const it of plan.batch) {
      const after = (it.after ?? []).map(resolve).filter((x): x is string => Boolean(x));
      if (it.id) {
        for (const b of after) relate(db, ACTOR, b, it.id, "blocks");
        setStatus(db, ACTOR, it.id, "todo", { reason: `plan ${t.id}: ${plan.why}` });
        queued.push(it.id);
      } else {
        const n = createTicket(db, ACTOR, {
          title: (it.title as string).trim(),
          brief: it.brief?.trim() ?? "",
          repo: (() => {
            const where = itemRepo(db, stream, it);
            return "repo" in where ? where.repo : null;
          })(),
          role: it.role ?? null,
          priority: it.priority ?? 2,
          acceptance: it.acceptance ?? [],
          stream,
          status: "todo",
          blockedBy: after,
          discoveredFrom: t.id,
          ...(it.release?.trim() ? { labels: [`${RELEASE_LABEL}${it.release.trim()}`] } : {}),
        });
        if (it.story?.trim()) setStory(db, ACTOR, n.id, parseStory(it.story));
        if (it.key) refs.set(it.key, n.id);
        created.push(n.id);
      }
    }
    event(db, ACTOR, "plan_applied", t.id, { stream: name, queued, created, why: plan.why, key });
    return { queued, created, why: plan.why };
  });
}

/** The key the plan pass was filed with (the stream's state then). */
export function planKey(db: Db, t: Ticket): string {
  const r = lastEventWith(db, "plan_filed", "stream", planStream(t) ?? GENERAL);
  return String((r?.payload as { key?: string } | undefined)?.key ?? "");
}
