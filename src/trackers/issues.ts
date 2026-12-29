// Tickets and the records they link to (docs/plans/linked-work.md): which tracker a repo uses and where a stream's issues
// go, linking a ticket to issues or filing one for it (one filer at a time), marking work internal, mirroring
// relations, and what a PR says so its tracker links it. A repo that requires issues gets no PR for its own work
// without one.

import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as relations from "../data/tables/relations.ts";
import * as repos from "../data/tables/repos.ts";
import { internalIds, OutboundError, outbound } from "../forge/outbound.ts";
import type { Home } from "../lib/home.ts";
import { pidAlive } from "../lib/lock.ts";
import { iso, nowMs } from "../lib/time.ts";
import { PrError, type PrOpening, type PrRow, prStatus } from "../prs/prs.ts";
import { STAGE, stageOf } from "../tasks/stages.ts";
import { renderStory, storyOf } from "../tasks/story.ts";
import { getStream } from "../tasks/streams.ts";
import { canQueue, getTicket, mustGet, type Ticket } from "../tasks/tickets.ts";
import * as claims from "./data/issue-claims.ts";
import * as issueLinks from "./data/issue-links.ts";
import * as moves from "./data/issue-moves.ts";
import * as internal from "./data/ticket-internal.ts";
import * as links from "./data/ticket-links.ts";
import * as places from "./data/ticket-places.ts";
import * as prIssues from "./data/tracker-prs.ts";
import * as repoTrackers from "./data/tracker-repos.ts";
import * as streamTrackers from "./data/tracker-streams.ts";
import { allTrackers, trackerByName } from "./index.ts";
import { changeFor, followers, placedOf, resolvePlace } from "./place.ts";
import { type Issue, issueBody, linkFor, type Place, type PlaceChange, type Tracker, titleFor } from "./tracker.ts";

export class IssueError extends Error {
  override name = "IssueError";
}

export type IssueCtx = { db: Db; home: Home; actor: Actor };
export type LinkRow = links.TicketLinkRow;

/** A repo's tracker setting and its adapter, or null when it has none (or names a tracker this Radar doesn't have). */
export function repoTracker(db: Db, repo: string | null | undefined): { row: repoTrackers.TrackerRepoRow; tracker: Tracker } | null {
  if (!repo) return null;
  const row = repoTrackers.get(db, repo);
  const tracker = row ? trackerByName(row.tracker) : null;
  return row && tracker ? { row, tracker } : null;
}

export type TrackerSetting = {
  tracker: string;
  team?: string | null;
  project?: string | null;
  milestone?: string | null;
  labels?: string[];
  /** The label each type of ticket's issue gets, over the defaults (TYPE_LABELS); an empty name: none. */
  typeLabels?: Record<string, string>;
  required?: boolean;
  moves?: "radar" | "tracker";
};

/** Sets which tracker a repo's team uses, where new issues go, the labels they get, whether its PRs must name one and
 *  who moves its issues as its PRs do. Unsaid parts keep what they were. */
export function setRepoTracker(db: Db, actor: Actor, repo: string, s: TrackerSetting): repoTrackers.TrackerRepoRow {
  if (!repos.exists(db, { name: repo })) throw new IssueError(`no repo named ${repo} (radar repo list)`);
  if (!trackerByName(s.tracker))
    throw new IssueError(
      `no tracker called ${s.tracker}: ${allTrackers()
        .map((t) => t.name)
        .join(", ")}, or none to take it off`,
    );
  const was = repoTrackers.get(db, repo);
  const keep = was?.tracker === s.tracker;
  const pick = (v: string | null | undefined, old: string | null | undefined) =>
    v === undefined ? (keep ? (old ?? null) : null) : v || null;
  const row: repoTrackers.TrackerRepoRow = {
    repo,
    tracker: s.tracker,
    team: pick(s.team, was?.team),
    project: pick(s.project, was?.project),
    milestone: pick(s.milestone, was?.milestone),
    required: s.required === undefined ? (keep ? (was?.required ?? 0) : 0) : s.required ? 1 : 0,
    labels: s.labels ?? (keep ? (was?.labels ?? []) : []),
    type_labels: { ...(keep ? (was?.type_labels ?? {}) : {}), ...(s.typeLabels ?? {}) },
    moves: s.moves ?? (keep ? (was?.moves ?? "radar") : "radar"),
    by: actor,
    at: nowMs(),
  };
  if (row.milestone && !row.project) throw new IssueError("a milestone belongs to a project: name the project too (--project)");
  repoTrackers.put(db, row);
  event(db, actor, "tracker_set", null, {
    repo,
    tracker: row.tracker,
    team: row.team,
    project: row.project,
    milestone: row.milestone,
    labels: row.labels,
    typeLabels: row.type_labels,
    required: row.required === 1,
    moves: row.moves,
  });
  return row;
}

export function unsetRepoTracker(db: Db, actor: Actor, repo: string): void {
  if (repoTrackers.remove(db, repo)) event(db, actor, "tracker_set", null, { repo, tracker: null });
}

export type StreamSetting = { project?: string | null; milestone?: string | null; labels?: string[] };

/** Where new issues for a stream's work go, over its repo's setting: its project (and milestone), and labels beside
 *  the repo's. Unsaid parts keep what they were; an empty setting takes it off. */
export function setStreamTracker(db: Db, actor: Actor, stream: string, s: StreamSetting): streamTrackers.TrackerStreamRow | null {
  if (!getStream(db, stream)) throw new IssueError(`no stream named ${stream} (radar stream list)`);
  const was = streamTrackers.get(db, stream);
  const pick = (v: string | null | undefined, old: string | null | undefined) => (v === undefined ? (old ?? null) : v || null);
  const row: streamTrackers.TrackerStreamRow = {
    stream,
    project: pick(s.project, was?.project),
    milestone: pick(s.milestone, was?.milestone),
    labels: s.labels ?? was?.labels ?? [],
    by: actor,
    at: nowMs(),
  };
  if (row.milestone && !row.project) throw new IssueError("a milestone belongs to a project: name the stream's project too (--project)");
  if (!row.project && !row.labels.length) {
    if (streamTrackers.remove(db, stream)) event(db, actor, "tracker_set", null, { stream, project: null });
    return null;
  }
  streamTrackers.put(db, row);
  event(db, actor, "tracker_set", null, { stream, project: row.project, milestone: row.milestone, labels: row.labels });
  return row;
}

/** Where a ticket's new issue goes: src/trackers/place.ts. */
export const placeFor = (db: Db, t: Ticket, row: repoTrackers.TrackerRepoRow): Place => resolvePlace(db, t, row).place;

export type PlaceSetting = { team?: string | null; project?: string | null; milestone?: string | null; labels?: string[] };

/** Where this ticket's issue goes, over what its parent, stream, source and repo say (src/trackers/place.ts). Unsaid
 *  parts keep what they were; an empty setting takes it off. Its filed issues, and those of the work whose place
 *  follows it, are moved to match (the place move). */
export function setTicketPlace(db: Db, actor: Actor, ticket: string, s: PlaceSetting): places.TicketPlaceRow | null {
  const t = mustGet(db, ticket);
  const was = places.get(db, t.id);
  const pick = (v: string | null | undefined, old: string | null | undefined) => (v === undefined ? (old ?? null) : v?.trim() || null);
  const row: places.TicketPlaceRow = {
    ticket: t.id,
    team: pick(s.team, was?.team),
    project: pick(s.project, was?.project),
    milestone: pick(s.milestone, was?.milestone),
    labels: s.labels ?? was?.labels ?? [],
    by: actor,
    at: nowMs(),
  };
  const empty = !row.team && !row.project && !row.milestone && !row.labels.length;
  tx(db, () => {
    if (empty) places.remove(db, t.id);
    else places.put(db, row);
    event(db, actor, "ticket_placed", t.id, { team: row.team, project: row.project, milestone: row.milestone, labels: row.labels });
  });
  return empty ? null : row;
}

export type Placing = {
  ticket: string;
  key: string;
  /** What named its project: "stream billing", "its parent's (…)"; null when nothing does. */
  from: string | null;
  want: Place;
  /** What Radar changes (or would, dry): null when it's where it belongs. */
  change: PlaceChange | null;
  /** What a person set that Radar leaves: "project Payments". */
  kept: string[];
};

/** Puts the issue Radar filed for a ticket (`key`) where its place says, as far as a person hasn't moved it; `dry`
 *  only reads it and says what would change. */
export async function placeIssue(c: IssueCtx, ticket: string, key: string, o: { dry?: boolean } = {}): Promise<Placing> {
  const t = mustGet(c.db, ticket);
  const rt = ticketTracker(c.db, t);
  const l = rt ? links.get(c.db, t.id, rt.tracker.name, key) : undefined;
  if (!rt || !l) throw new IssueError(`${key} isn't an issue of ${t.id}'s tracker`);
  if (!l.filed) throw new IssueError(`${key} was linked, not filed by Radar: it stays where people put it`);
  const { place: want, from } = resolvePlace(c.db, t, rt.row);
  const issue = await rt.tracker.lookup(c, key);
  const { change, kept } = changeFor(want, issue, l.placed);
  const out = { ticket: t.id, key, from, want, change, kept };
  if (o.dry || !change) return out;
  if (!rt.tracker.place) throw new IssueError(`${rt.tracker.label} can't move issues here`);
  const after = await rt.tracker.place(c, key, change);
  const last = l.placed ? (JSON.parse(l.placed) as { project: string | null; milestone: string | null }) : null;
  const placed = JSON.stringify({
    project: change.project ? (after.project ?? null) : (last?.project ?? null),
    milestone: change.project || change.milestone ? (after.milestone ?? null) : (last?.milestone ?? null),
  });
  links.patch(c.db, l, { placed });
  event(c.db, c.actor, "issue_placed", t.id, {
    tracker: rt.tracker.name,
    key,
    project: change.project,
    milestone: change.milestone,
    labels: [...change.labels, ...change.optional],
    from,
    ...(kept.length ? { kept } : {}),
  });
  return out;
}

/** The repo whose tracker a ticket's issue is in: its own, or for work outside a repo (an epic), its first child's
 *  that has a tracker. */
export function trackerRepoOf(db: Db, t: Ticket): string | null {
  if (t.repo || t.type !== "epic") return t.repo;
  for (const r of relations.list(db, { src: t.id, kind: "parent_of" }, { order: [["created_at", "asc"]] })) {
    const c = getTicket(db, r.dst);
    if (c?.repo && repoTrackers.get(db, c.repo)) return c.repo;
  }
  return null;
}

/** The tracker a ticket's issue is in, and the setting it's filed by: its repo's (for an epic outside a repo, its first
 *  child's); for work outside a repo whose own place names a team (a customer's case), that team in the tracker its
 *  children's repos use, or the one tracker Radar's repos use, with none of a repo's project or labels. */
export function ticketTracker(db: Db, t: Ticket): { row: repoTrackers.TrackerRepoRow; tracker: Tracker } | null {
  return ownTracker(db, t) ?? (t.repo ? null : blockTracker(db, t));
}

/** For work with no repo (research, a plan) that blocks or is blocked by work with an issue: that work's tracker, so
 *  the block shows there. */
function blockTracker(db: Db, t: Ticket): { row: repoTrackers.TrackerRepoRow; tracker: Tracker } | null {
  const others = [
    ...relations.list(db, { src: t.id, kind: "blocks" }).map((r) => r.dst),
    ...relations.list(db, { dst: t.id, kind: "blocks" }).map((r) => r.src),
  ];
  for (const id of others) {
    const o = getTicket(db, id);
    const l = o ? mainLink(db, o.id) : undefined;
    const rt = o && l ? ownTracker(db, o) : null;
    if (rt && rt.tracker.name === l?.service) return rt;
  }
  return null;
}

function ownTracker(db: Db, t: Ticket): { row: repoTrackers.TrackerRepoRow; tracker: Tracker } | null {
  const team = t.repo ? null : places.get(db, t.id)?.team;
  const repo = trackerRepoOf(db, t);
  if (!team) return repoTracker(db, repo);
  const names = repo ? [repoTrackers.get(db, repo)?.tracker] : [...new Set(repoTrackers.list(db).map((r) => r.tracker))];
  const tracker = names.length === 1 && names[0] ? trackerByName(names[0]) : undefined;
  if (!tracker) return null;
  return {
    tracker,
    row: {
      repo: "",
      tracker: tracker.name,
      team,
      project: null,
      milestone: null,
      required: 0,
      labels: [],
      type_labels: {},
      moves: "radar",
      by: "radar",
      at: 0,
    },
  };
}

/** Queues the place move for each issue Radar filed for this ticket and for the work whose place follows it (its
 *  children, the work found from it), once each. */
export function queuePlace(db: Db, ticket: string, why: string, seen = new Set<string>()): void {
  if (seen.has(ticket) || seen.size > 200) return;
  seen.add(ticket);
  for (const l of links.ofTicket(db, ticket))
    if (l.filed && l.role !== "context" && trackerByName(l.service)?.place)
      enqueue(db, { tracker: l.service, key: l.key, action: "place", other: ticket, why });
  for (const f of followers(db, ticket)) queuePlace(db, f, why, seen);
}

const RANK: Record<links.Role, number> = { finishes: 0, "part-of": 1, context: 2 };
/** A ticket's links: what its work finishes, then what it's part of, then context, each oldest first. */
export const linksOf = (db: Db, ticket: string): LinkRow[] =>
  links.ofTicket(db, ticket).sort((a, b) => RANK[a.role] - RANK[b.role] || a.at - b.at);

/** The ticket's links into its repo's tracker that its work is for (finishes or part of), oldest first. */
export function workLinks(db: Db, t: Pick<Ticket, "id" | "repo">): LinkRow[] {
  const rt = repoTracker(db, t.repo);
  return rt ? links.ofTicket(db, t.id).filter((l) => l.service === rt.tracker.name && l.role !== "context") : [];
}

export const internalOf = (db: Db, ticket: string): internal.TicketInternalRow | null => internal.get(db, ticket) ?? null;

/** Whether a ticket's work needs an issue before its PR opens: its own work (not a PR's rounds, a review or a
 *  step-back) in a repo whose tracker requires issues. */
export function needsIssue(db: Db, t: Pick<Ticket, "repo" | "stage" | "type">): boolean {
  return !!repoTracker(db, t.repo)?.row.required && t.type !== "epic" && stageOf(t) === STAGE.build;
}

/** Filing, linking and exempting are the lead's and the person's: a worker says in its handoff which issue it is. */
export function mayFile(actor: Actor): void {
  if (!canQueue(actor))
    throw new IssueError(
      "linking, filing and exempting tracker issues is your lead's (today, Radar): say in your handoff which issue this work is for",
    );
}

function trackerFor(db: Db, t: Ticket): { row: repoTrackers.TrackerRepoRow; tracker: Tracker } {
  const rt = ticketTracker(db, t);
  if (!rt)
    throw new IssueError(
      t.repo
        ? `${t.repo} has no tracker: radar tracker set ${t.repo} --tracker <${allTrackers()
            .map((x) => x.name)
            .join("|")}> …`
        : `${t.id} isn't in a repo, so it has no tracker: name the service (--service <name>), or the team its issue goes in (radar issue place ${t.id} --team <key>)`,
    );
  return rt;
}

/** How long a claim on a ticket's issue holds: longer than a tracker takes to answer. */
const CLAIM_MS = 2 * 60_000;

/** Whether someone is filing or linking the ticket's issue now (in this process or another that's still running). */
export function claimed(db: Db, ticket: string, now = nowMs()): claims.IssueClaimRow | null {
  const c = claims.get(db, ticket);
  return c && c.until > now && pidAlive(c.pid) ? c : null;
}

/** Runs `fn` holding the ticket's claim, so the conductor and the lead never both file or link its issue. */
async function holding<T>(db: Db, actor: Actor, ticket: string, fn: () => Promise<T>): Promise<T> {
  const at = nowMs();
  tx(db, () => {
    const other = claimed(db, ticket, at);
    if (other)
      throw new IssueError(`${other.holder} is filing or linking ${ticket}'s issue now: look again in a minute (radar issue ${ticket})`);
    claims.put(db, { ticket, holder: actor, pid: process.pid, at, until: at + CLAIM_MS });
  });
  try {
    return await fn();
  } finally {
    claims.remove(db, ticket, process.pid, at);
  }
}

/** What a worker reads of a record: its description and latest comments, short. */
export function snapshotOf(issue: Issue): string {
  const parts = [issue.description.trim().slice(0, 4000)];
  for (const c of issue.comments)
    parts.push(`${c.who}, ${Number.isFinite(c.at) ? iso(c.at).slice(0, 10) : ""}: ${c.text.trim().slice(0, 1000)}`);
  return parts.filter(Boolean).join("\n\n");
}

type LinkOpts = { kind?: links.Kind; role?: links.Role };

function record(db: Db, actor: Actor, t: Ticket, tracker: Tracker, issue: Issue, filed: boolean, o: LinkOpts): LinkRow {
  // An issue with children is named, never closed, by a PR: it closes once they all have (the settle move).
  const role = o.role ?? (issue.children.length ? "part-of" : "finishes");
  const row: LinkRow = {
    ticket: t.id,
    service: tracker.name,
    key: issue.key,
    // An epic outside any repo that names its own team is a customer's case (docs/plans/customer-requests.md).
    kind: o.kind ?? (t.type === "epic" && !t.repo && places.get(db, t.id)?.team ? "case" : "work-item"),
    role,
    url: issue.url,
    title: issue.title,
    filed: filed ? 1 : 0,
    snapshot: snapshotOf(issue),
    read_at: nowMs(),
    described: filed ? issue.description : null,
    kept: 0,
    placed: filed ? placedOf(issue) : null,
    by: actor,
    at: nowMs(),
  };
  const replaced =
    role === "finishes"
      ? links.ofTicket(db, t.id).filter((l) => l.service === tracker.name && l.filed && l.role === "finishes" && l.key !== issue.key)
      : [];
  tx(db, () => {
    // An issue Radar filed for the ticket, now replaced by the one its work finishes, is a duplicate of it.
    for (const old of replaced) {
      links.remove(db, t.id, old.service, old.key);
      if (!links.ofRecord(db, old.service, old.key).length)
        enqueue(db, { tracker: old.service, key: old.key, action: "duplicate", other: issue.key, why: `${t.id} is for ${issue.key}` });
    }
    links.put(db, row);
    internal.remove(db, t.id);
    event(db, actor, filed ? "issue_created" : "issue_linked", t.id, {
      tracker: tracker.name,
      key: issue.key,
      url: issue.url,
      kind: row.kind,
      role: row.role,
      closes: row.role === "finishes",
      ...(replaced.length ? { replaces: replaced.map((r) => r.key) } : {}),
    });
  });
  queueRelations(db, t.id);
  return row;
}

/** The tracker a reference is for: the named one, the ticket's repo's when it reads the reference, or the one tracker
 *  that does. */
function trackerForRef(db: Db, t: Ticket, ref: string, service?: string): Tracker {
  if (service) {
    const named = trackerByName(service);
    if (!named)
      throw new IssueError(
        `no tracker called ${service}: ${allTrackers()
          .map((x) => x.name)
          .join(", ")}`,
      );
    return named;
  }
  const own = repoTracker(db, t.repo)?.tracker;
  if (own?.parse(ref)) return own;
  const reading = allTrackers().filter((x) => x.parse(ref));
  if (reading.length === 1) return reading[0] as Tracker;
  if (own) return own;
  return trackerFor(db, t).tracker;
}

/** Links a ticket to an issue that exists (its key or URL), read from the tracker to check it and keep its title and
 *  text. A ticket can link any number; one Radar filed for it that the new one replaces (both finish the work) is
 *  marked a duplicate of it. */
export async function linkIssue(c: IssueCtx, ticket: string, ref: string, o: LinkOpts & { service?: string } = {}): Promise<LinkRow> {
  const t = mustGet(c.db, ticket);
  const tracker = trackerForRef(c.db, t, ref, o.service);
  const key = tracker.parse(ref);
  if (!key) throw new IssueError(`${ref} isn't a ${tracker.label} issue's key or link`);
  return holding(c.db, c.actor, t.id, async () => record(c.db, c.actor, t, tracker, await tracker.lookup(c, key), false, o));
}

/** Why `text` can't go to a tracker: Radar's ids stay inside Radar, as in a PR. Null when it can. */
export function issueTextProblem(title: string, description: string): string | null {
  try {
    outbound({ "the issue's title": title, "its summary": description });
    return null;
  } catch (e) {
    if (e instanceof OutboundError) return e.message;
    throw e;
  }
}

/** The brief's first paragraph: what a filed issue says for people when it's given no summary of its own. */
export const firstParagraph = (brief: string): string =>
  brief
    .trim()
    .split(/\n\s*\n/)[0]
    ?.trim() ?? "";

/** What Radar would file for a ticket, or write over the description of an issue it filed: its title, and a
 *  description telling the ticket's story (src/tasks/story.ts: its summary, or `summary`, or the brief's first
 *  paragraph; its sections; its requirements, ticked as met), with the brief under Agent notes (left out when it names
 *  Radar's ids). Null `problem` when it can go out. */
export function issueDraft(
  db: Db,
  t: Tracker,
  ticket: Ticket,
  summary?: string | null,
): { title: string; description: string; problem: string | null } {
  const story = storyOf(db, ticket.id);
  const sum = story.summary?.trim() || summary?.trim() || firstParagraph(ticket.brief) || ticket.title;
  const body = renderStory(story, ticket.acceptance, { summary: sum });
  const problem = issueTextProblem(ticket.title, body);
  const notes = internalIds(ticket.brief).length ? null : ticket.brief;
  return { title: ticket.title, description: issueBody(t, { story: body, notes }), problem };
}

/** Files a new issue for a ticket where its repo's and stream's settings say. Refused when the ticket already has an
 *  issue its work finishes (unlink it first), or while someone else is filing or linking one. */
export async function createIssue(c: IssueCtx, ticket: string, o: { summary?: string | null } = {}): Promise<LinkRow> {
  const t = mustGet(c.db, ticket);
  const { row, tracker } = trackerFor(c.db, t);
  if (!row.team)
    throw new IssueError(
      `${t.repo}'s tracker files no new issues (no team set): link one that exists (radar issue link ${t.id} <key>), or set one: radar tracker set ${t.repo} --team <${tracker.team}>`,
    );
  const has = links.ofTicket(c.db, t.id).filter((l) => l.service === tracker.name && l.role === "finishes");
  if (has.length)
    throw new IssueError(
      `${t.id} already has ${has.map((l) => l.key).join(", ")}: its work finishes that. To file another instead, radar issue unlink ${t.id} ${has[0]?.key} first`,
    );
  const draft = issueDraft(c.db, tracker, t, o.summary);
  if (draft.problem)
    throw new IssueError(`${draft.problem} Give the issue its own summary with --issue-body "…", or link one that exists.`);
  return holding(c.db, c.actor, t.id, async () => {
    const issue = await tracker.create(c, placeFor(c.db, t, row), { title: draft.title, description: draft.description });
    return record(c.db, c.actor, t, tracker, issue, true, { role: "finishes" });
  });
}

/** Marks a ticket's work internal: it has no issue, and its PR opens without one, for the reason given. */
export function exemptIssue(db: Db, actor: Actor, ticket: string, why: string): internal.TicketInternalRow {
  const t = mustGet(db, ticket);
  if (!why.trim()) throw new IssueError('say why the work has no issue: --why "…" (internal tooling, a fix to Radar\'s own setup…)');
  const row: internal.TicketInternalRow = { ticket: t.id, why: why.trim(), by: actor, at: nowMs() };
  internal.put(db, row);
  event(db, actor, "issue_exempt", t.id, { why: row.why });
  return row;
}

/** Forgets one of a ticket's links (`key`), or all of them and whether it's internal. */
export function unlinkIssue(db: Db, actor: Actor, ticket: string, key?: string): void {
  const all = links.ofTicket(db, ticket);
  if (key) {
    const k = key.toUpperCase();
    const l = all.find((x) => x.key.toUpperCase() === k);
    if (!l) throw new IssueError(`${ticket} isn't linked to ${key}${all.length ? `: it links ${all.map((x) => x.key).join(", ")}` : ""}`);
    links.remove(db, ticket, l.service, l.key);
    event(db, actor, "issue_unlinked", ticket, { key: l.key });
    return;
  }
  const was = internal.remove(db, ticket);
  if (!all.length && !was) throw new IssueError(`${ticket} has no issue linked and isn't marked internal`);
  links.removeAll(db, ticket);
  event(db, actor, "issue_unlinked", ticket, { key: all.map((l) => l.key).join(", ") || null });
}

/** Queues a change in a tracker unless the same one is already waiting. */
export function enqueue(
  db: Db,
  m: { tracker: string; key: string; action: moves.Action; other?: string | null; why: string; at?: number },
): void {
  if (moves.waiting(db, { tracker: m.tracker, key: m.key, action: m.action, other: m.other ?? null })) return;
  const at = m.at ?? nowMs();
  moves.insert(db, {
    tracker: m.tracker,
    key: m.key,
    action: m.action,
    other: m.other ?? null,
    why: m.why,
    next_at: at,
    created_at: nowMs(),
  });
}

/** Queues the ticket's relations (blocks, parent, related, found from) to tickets that have issues in the same tracker, as relations
 *  between the issues, each once. */
export function queueRelations(db: Db, ticket: string): void {
  const touching = [...relations.list(db, { src: ticket }), ...relations.list(db, { dst: ticket })];
  for (const r of touching) queueRelation(db, r.src, r.kind, r.dst);
}

/** The issue a ticket's work is for, for mirroring its relations: the first it finishes, or else the first it's part of. */
const mainLink = (db: Db, ticket: string): LinkRow | undefined => {
  const own = links.ofTicket(db, ticket).filter((l) => l.role !== "context");
  return own.find((l) => l.role === "finishes") ?? own[0];
};

/** The issue of the parent ticket (an epic, a customer's case) of the work whose issue is `key`, in the same tracker:
 *  for settling it when the tracker closes `key` itself. */
export function parentIssueOf(db: Db, service: string, key: string): string | null {
  for (const l of links.ofRecord(db, service, key)) {
    const parent = relations.list(db, { dst: l.ticket, kind: "parent_of" })[0]?.src;
    const p = parent ? mainLink(db, parent) : undefined;
    if (p && p.service === service && p.key !== key) return p.key;
  }
  return null;
}

/** A block between tickets taken away: queued to come off their issues, when Radar put it there. */
export function queueUnblock(db: Db, src: string, dst: string): void {
  const a = mainLink(db, src);
  const b = mainLink(db, dst);
  if (!a || !b || a.service !== b.service || !issueLinks.exists(db, { tracker: a.service, a: a.key, kind: "blocks", b: b.key })) return;
  enqueue(db, { tracker: a.service, key: a.key, action: "unblock", other: b.key, why: `${src} no longer blocks ${dst}` });
}

/** One relation between tickets, mirrored when both ends have issues in the same tracker. */
export function queueRelation(db: Db, src: string, kind: string, dst: string): void {
  const k =
    kind === "blocks" ? "blocks" : kind === "parent_of" ? "parent" : kind === "related" || kind === "discovered_from" ? "related" : null;
  if (!k) return;
  const a = mainLink(db, src);
  const b = mainLink(db, dst);
  if (!a || !b || a.service !== b.service || a.key === b.key) return;
  if (issueLinks.exists(db, { tracker: a.service, a: a.key, kind: k, b: b.key })) return;
  // Related runs both ways: one link is enough.
  if (k === "related" && issueLinks.exists(db, { tracker: a.service, a: b.key, kind: k, b: a.key })) return;
  enqueue(db, { tracker: a.service, key: a.key, action: k, other: b.key, why: `${src} ${kind} ${dst}` });
}

/** Whether `text` already names `key` as a word. */
const names = (text: string, key: string) =>
  new RegExp(`(^|[^A-Za-z0-9-])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "i").test(text);

const OPEN = new Set(["backlog", "todo", "in_progress", "review"]);

/** Whether a PR for `tickets` finishes `key`: no other open ticket's work finishes it too. */
function lastToFinish(db: Db, service: string, key: string, tickets: Set<string>): boolean {
  return !links
    .ofRecord(db, service, key)
    .some((l) => l.role === "finishes" && !tickets.has(l.ticket) && OPEN.has(getTicket(db, l.ticket)?.status ?? ""));
}

/** What a PR opening for these tickets says so the repo's tracker links their issues: the issue's key before the
 *  title (when they finish one issue) and a line per issue in the body, closing an issue only when no other open
 *  ticket's work finishes it too, and naming the rest. Refuses when the repo requires issues and a ticket's own work
 *  has none (and isn't marked internal). Records the PR's issues by its branch, so its opening and its merge move
 *  them. */
export function prText(o: PrOpening): { title: string; body: string } {
  const rt = repoTracker(o.db, o.repo.name);
  if (!rt) return { title: o.title, body: o.body };
  const rows = o.tickets.map((t) => ({ t, own: workLinks(o.db, t) }));
  const missing = rows.filter(({ t, own }) => !own.length && !internal.get(o.db, t.id) && needsIssue(o.db, t)).map(({ t }) => t);
  if (missing.length)
    throw new PrError(
      `${o.repo.name} needs every pull request to name its ${rt.tracker.label} issue, and ${missing.map((t) => t.id).join(", ")} ${missing.length === 1 ? "has" : "have"} none. ` +
        `Your lead (today, Radar) links one (radar issue link <ticket> <key>), files one (radar issue create <ticket>) or marks the work internal (radar issue exempt <ticket> --why "…"); then open it again`,
    );
  const ids = new Set(o.tickets.map((t) => t.id));
  const named = new Map<string, boolean>();
  for (const { own } of rows)
    for (const l of own) {
      const closes = l.role === "finishes" && lastToFinish(o.db, l.service, l.key, ids);
      named.set(l.key, (named.get(l.key) ?? false) || closes);
    }
  if (!named.size) return { title: o.title, body: o.body };
  const finishing = [...new Set(rows.flatMap(({ own }) => own.filter((l) => l.role === "finishes").map((l) => l.key)))];
  // What the work finishes first, then what it's part of.
  const keys = [...finishing, ...[...named.keys()].filter((k) => !finishing.includes(k))];
  const lead = finishing.length ? finishing : keys;
  const only = lead.length === 1 ? (lead[0] as string) : null;
  const title = only && !names(o.title, only) ? titleFor(rt.tracker, only, o.title) : o.title;
  const lines = keys.filter((k) => !names(o.body, k)).map((k) => linkFor(rt.tracker, k, named.get(k) === true));
  const body = lines.length ? `${o.body.trimEnd()}${o.body.trim() ? "\n\n" : ""}${lines.join("\n")}` : o.body;
  prIssues.put(o.db, {
    repo: o.repo.name,
    head: o.head,
    tracker: rt.tracker.name,
    issues: keys.map((key) => ({ key, closes: named.get(key) === true })),
    at: nowMs(),
  });
  return { title, body };
}

/** PRs Radar takes on that name no issue in a repo that requires one, and whose ticket has none and isn't internal: a
 *  round's worker can't file one, so whoever hands the PR over does. One whose title Radar hasn't read yet isn't judged. */
export function prsWithoutIssue(db: Db, rows: PrRow[]): string[] {
  const missing = rows.flatMap((r) => {
    const rt = repoTracker(db, r.repo);
    const snap = prStatus(r)?.snap;
    if (!rt?.row.required || !snap) return [];
    const t = r.ticket ? getTicket(db, r.ticket) : null;
    if (t && (workLinks(db, t).length || internal.get(db, t.id))) return [];
    // With the repo's team known, only its keys count: `SHA-256` in a description isn't an issue.
    const team = rt.row.team?.toUpperCase();
    const keys = keysIn(rt.tracker, `${snap.title}\n${snap.headRef}\n${snap.body ?? ""}`).filter((k) => !team || k.startsWith(`${team}-`));
    if (keys.length || prIssues.get(db, rt.row.repo, snap.headRef)) return [];
    return [{ key: r.key, label: rt.tracker.label, ticket: t?.id }];
  });
  if (!missing.length) return [];
  const [m] = missing as [(typeof missing)[number], ...typeof missing];
  return [
    `${missing.map((x) => x.key).join(", ")} ${missing.length === 1 ? "names" : "name"} no ${m.label} issue, and ${missing.length === 1 ? "its repo requires" : "their repos require"} one. Give ${missing.length === 1 ? "it" : "each"} one before its first round, whose worker can't: radar issue create|link|exempt ${missing.length === 1 && m.ticket ? m.ticket : "<the PR's ticket>"}`,
  ];
}

const ROLE_WORDS: Record<links.Role, string> = {
  finishes: "its work finishes it",
  "part-of": "its work is part of it",
  context: "context",
};

/** What `radar show` and the ticket's page say about its issues. */
export function issueFacts(db: Db, t: Ticket): { label: string; text: string; url?: string | null }[] {
  const own = linksOf(db, t.id);
  if (own.length)
    return own.map((l) => ({
      label: l.role === "context" ? "Linked" : "Issue",
      text: `${l.key}${l.title ? ` ${l.title}` : ""} (${l.kind}; ${ROLE_WORDS[l.role]})`,
      url: l.url,
    }));
  const why = internal.get(db, t.id)?.why;
  if (why) return [{ label: "Issue", text: `none: internal work (${why})` }];
  if (needsIssue(db, t)) return [{ label: "Issue", text: "none yet: its pull request needs one (radar issue link|create|exempt)" }];
  return [];
}

/** What a worker's prompt says about its ticket's linked records: each one's key, kind and role, title and link, and
 *  its text as Radar last read it, with how to read them again and comment. */
export function linkedContext(db: Db, ticket: string): string | null {
  const own = linksOf(db, ticket);
  if (!own.length) return null;
  const blocks = own.map((l) => {
    const head = `- **${l.key}**${l.title ? ` ${l.title}` : ""} (${l.kind}; ${ROLE_WORDS[l.role]})${l.url ? ` ${l.url}` : ""}`;
    return l.snapshot ? `${head}\n${l.snapshot.replace(/^/gm, "  > ")}` : head;
  });
  return [
    "### Linked records",
    'The records other systems hold that this work is for, as Radar last read them. Read them again with `radar issue`. Add a comment to one with `radar issue comment <key> "…"`: only these, and never with Radar\'s ids in it.',
    ...blocks,
  ].join("\n");
}

/** Open tickets whose repo requires issues and that have none (nor an exemption), that are their own work. */
export const ticketsWithoutIssue = (db: Db, ids: string[]): Ticket[] =>
  ids.map((id) => getTicket(db, id)).filter((t): t is Ticket => !!t && needsIssue(db, t));

/** The key a ticket's title starts with (`ENG-123: …`, `ENG-123 …`), when the tracker reads it as one of its own. */
export function keyInTitle(t: Tracker, title: string): string | null {
  const first = /^\s*\[?([^\s:\]]+)\]?[:\s]/.exec(title)?.[1];
  return first ? t.parse(first) : null;
}

/** The tracker's issue keys a text names anywhere (`… (ENG-12)`): an epic that names one is that issue's, to link. */
export const keysIn = (t: Tracker, text: string): string[] => [
  ...new Set([...text.matchAll(/\b[A-Za-z][A-Za-z0-9]{0,9}-\d+\b/g)].flatMap((m) => t.parse(m[0]) ?? [])),
];

/** Adds a comment to a record linked to a ticket, through the tracker and Radar's credential. A worker may comment only
 *  on its own ticket's records; anyone else on any ticket's. */
export async function commentOn(c: IssueCtx, key: string, text: string, o: { ownTicket: string | null }): Promise<LinkRow> {
  const k = key.toUpperCase();
  const pool = o.ownTicket ? links.ofTicket(c.db, o.ownTicket) : null;
  const l = pool ? pool.find((x) => x.key.toUpperCase() === k) : allTrackers().flatMap((t) => links.ofRecord(c.db, t.name, k))[0];
  if (!l)
    throw new IssueError(
      o.ownTicket
        ? `${key} isn't linked to your ticket ${o.ownTicket}: you may comment only on ${pool?.map((x) => x.key).join(", ") || "its records, and it has none"}`
        : `no ticket links ${key}: link it first (radar issue link <ticket> ${key})`,
    );
  if (!text.trim()) throw new IssueError('say what to comment: radar issue comment <key> "…"');
  try {
    outbound({ "the comment": text });
  } catch (e) {
    if (e instanceof OutboundError) throw new IssueError(e.message);
    throw e;
  }
  const tracker = trackerByName(l.service);
  if (!tracker?.comment) throw new IssueError(`Radar can't comment in ${tracker?.label ?? l.service}`);
  await tracker.comment(c, l.key, text.trim());
  event(c.db, c.actor, "issue_commented", l.ticket, { tracker: l.service, key: l.key, chars: text.trim().length });
  return l;
}

/** What `describeIssue` did: wrote the story over the description, found it already said that, or left a description a
 *  person edited since Radar last wrote it (kept). */
export type Described = "written" | "same" | "kept";

/** Rewrites the description of an issue Radar filed for `ticket` from the ticket's story, as it is now. A description a
 *  person changed since Radar last wrote it is theirs: it's left as it is, and Radar leaves it from then on, unless
 *  `force` (radar issue describe --force). Throws an IssueError when the story can't go out, or the tracker can't. */
export async function describeIssue(c: IssueCtx, ticket: string, key: string, o: { force?: boolean } = {}): Promise<Described> {
  const t = mustGet(c.db, ticket);
  const l = links.ofTicket(c.db, t.id).find((x) => x.key === key);
  if (!l?.filed) throw new IssueError(`${key} isn't an issue Radar filed for ${t.id}: Radar only comments on it`);
  const tracker = trackerByName(l.service);
  if (!tracker?.update) throw new IssueError(`Radar can't change an issue's description in ${tracker?.label ?? l.service}`);
  if (l.kept && !o.force) return "kept";
  const draft = issueDraft(c.db, tracker, t);
  if (draft.problem) throw new IssueError(draft.problem);
  const now = await tracker.lookup(c, l.key);
  if (!o.force && l.described !== null && now.description.trim() !== l.described.trim()) {
    links.patch(c.db, l, { kept: 1 });
    event(c.db, c.actor, "issue_description_kept", t.id, { tracker: l.service, key: l.key });
    return "kept";
  }
  if (now.description.trim() === draft.description.trim()) {
    links.patch(c.db, l, { described: now.description, kept: 0 });
    return "same";
  }
  const after = await tracker.update(c, l.key, { description: draft.description });
  links.patch(c.db, l, { described: after.description, kept: 0, snapshot: snapshotOf(after), read_at: nowMs() });
  event(c.db, c.actor, "issue_described", t.id, { tracker: l.service, key: l.key });
  return "written";
}
