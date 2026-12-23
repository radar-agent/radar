// Where a ticket's issue sits in its tracker: its team, project, milestone and labels (docs/plans/customer-requests.md,
// step 2). The project comes from the first that names one: the ticket's own place (radar issue place), its parent's
// (so an epic's children sit with it), its stream's, the work it was found from, its repo's; the milestone comes with
// it. A milestone the ticket names itself, or a `release:<name>` label (what a plan pass gives work that rolls out
// together), is a milestone of that project. Labels add up: the repo's, the stream's, its ancestors' own and its own,
// with the label for its type (bug: Bug) where the tracker has one.
//
// Radar places the issues it filed, and moves one only where it has no project or milestone, or still has what Radar
// last set: a person's move in the tracker stays. Labels are only added.

import type { Db } from "../data/db.ts";
import * as relations from "../data/tables/relations.ts";
import { RELEASE_LABEL } from "../tasks/planpass.ts";
import { streamOf } from "../tasks/streams.ts";
import { getTicket, type Ticket } from "../tasks/tickets.ts";
import * as places from "./data/ticket-places.ts";
import type * as repoTrackers from "./data/tracker-repos.ts";
import * as streamTrackers from "./data/tracker-streams.ts";
import type { Issue, Place, PlaceChange } from "./tracker.ts";

/** The label each type of ticket's issue gets when its repo names none: the names Linear starts a workspace with. */
export const TYPE_LABELS: Record<string, string> = { bug: "Bug", task: "Feature", chore: "Improvement" };

/** How deep a ticket's parents and sources are followed for its place. */
const DEPTH = 6;

export const parentOf = (db: Db, id: string): string | null =>
  relations.list(db, { dst: id, kind: "parent_of" }, { order: [["created_at", "asc"]] })[0]?.src ?? null;
const sourceOf = (db: Db, id: string): string | null =>
  relations.list(db, { dst: id, kind: "discovered_from" }, { order: [["created_at", "asc"]] })[0]?.src ?? null;
/** The tickets whose place follows this one's: its children and the work found from it. */
export const followers = (db: Db, id: string): string[] =>
  relations
    .list(db, { src: id })
    .filter((r) => r.kind === "parent_of" || r.kind === "discovered_from")
    .map((r) => r.dst);

export const releaseOf = (t: Pick<Ticket, "labels">): string | null =>
  t.labels
    .find((l) => l.startsWith(RELEASE_LABEL))
    ?.slice(RELEASE_LABEL.length)
    .trim() || null;

type Where = { project: string; milestone: string | null; from: string };

/** The project (and its milestone) a ticket's issue goes in, and what said so; null when nothing names one. */
function whereOf(db: Db, t: Ticket, row: repoTrackers.TrackerRepoRow | null, depth: number): Where | null {
  if (depth > DEPTH) return null;
  const own = places.get(db, t.id);
  const named = own?.milestone ?? releaseOf(t);
  const base = own?.project ? { project: own.project, milestone: null, from: "its own place" } : inherited(db, t, row, depth);
  return base ? { ...base, milestone: named ?? base.milestone } : null;
}

function inherited(db: Db, t: Ticket, row: repoTrackers.TrackerRepoRow | null, depth: number): Where | null {
  const parent = parentOf(db, t.id);
  const p = parent ? getTicket(db, parent) : null;
  const fromParent = p ? whereOf(db, p, null, depth + 1) : null;
  if (fromParent) return { ...fromParent, from: `its parent's (${fromParent.from})` };
  const stream = streamOf(db, t).stream;
  const s = stream ? streamTrackers.get(db, stream) : undefined;
  if (s?.project) return { project: s.project, milestone: s.milestone, from: `stream ${stream}` };
  const source = sourceOf(db, t.id);
  const src = source ? getTicket(db, source) : null;
  const fromSource = src ? whereOf(db, src, null, depth + 1) : null;
  if (fromSource) return { ...fromSource, from: `the work it came from (${fromSource.from})` };
  return row?.project ? { project: row.project, milestone: row.milestone, from: `repo ${row.repo}` } : null;
}

/** The labels a ticket's own place and its ancestors' add. */
function ownLabels(db: Db, id: string, depth = 0): string[] {
  if (depth > DEPTH) return [];
  const parent = parentOf(db, id);
  return [...(parent ? ownLabels(db, parent, depth + 1) : []), ...(places.get(db, id)?.labels ?? [])];
}

/** Where a ticket's issue goes in its repo's tracker (`row`), and what named its project. */
export function resolvePlace(db: Db, t: Ticket, row: repoTrackers.TrackerRepoRow): { place: Place; from: string | null } {
  const where = whereOf(db, t, row, 0);
  const stream = streamOf(db, t).stream;
  const s = stream ? streamTrackers.get(db, stream) : undefined;
  const typed = row.type_labels[t.type] ?? TYPE_LABELS[t.type];
  const labels = [...new Set([...row.labels, ...(s?.labels ?? []), ...ownLabels(db, t.id)])];
  return {
    place: {
      team: places.get(db, t.id)?.team ?? row.team ?? "",
      project: where?.project ?? null,
      milestone: where?.milestone ?? null,
      labels,
      optional: typed && !labels.includes(typed) ? [typed] : [],
    },
    from: where?.from ?? null,
  };
}

/** The project and milestone an issue Radar filed was read back with, as `ticket_links.placed` keeps them; null for a
 *  tracker that doesn't say. */
export const placedOf = (issue: Issue): string | null =>
  issue.project === undefined ? null : JSON.stringify({ project: issue.project ?? null, milestone: issue.milestone ?? null });

type Placed = { project: string | null; milestone: string | null };
const parsePlaced = (s: string | null): Placed | null => {
  if (!s) return null;
  try {
    return JSON.parse(s) as Placed;
  } catch {
    return null;
  }
};

/** What to change of an issue to put it where `want` says, given what Radar last set (`placed`), and what a person
 *  moved that Radar leaves. Null when nothing needs to change. */
export function changeFor(want: Place, issue: Issue, placed: string | null): { change: PlaceChange | null; kept: string[] } {
  const last = parsePlaced(placed);
  const kept: string[] = [];
  const ours = (now: string | null | undefined, then: string | null | undefined) => !now || (then !== undefined && now === then);
  let project: string | null = null;
  if (issue.project !== undefined && want.project && issue.project !== want.project) {
    if (ours(issue.project, last?.project)) project = want.project;
    else kept.push(`project ${issue.project}`);
  }
  let milestone: string | null = null;
  const lands = project ?? issue.project;
  if (issue.milestone !== undefined && want.milestone && lands === want.project && (project || issue.milestone !== want.milestone)) {
    if (project || ours(issue.milestone, last?.milestone)) milestone = want.milestone;
    else kept.push(`milestone ${issue.milestone}`);
  }
  const has = new Set(issue.labels ?? []);
  const labels = issue.labels ? want.labels.filter((l) => !has.has(l)) : [];
  const optional = issue.labels ? want.optional.filter((l) => !has.has(l)) : [];
  const change = project || milestone || labels.length || optional.length ? { project, milestone, labels, optional } : null;
  return { change, kept };
}
