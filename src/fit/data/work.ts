// What the fit module reads of a ticket's work to grade it (src/fit/outcome.ts): its runs, the events that say how it
// went, its pull request, and what came after it merged. Nothing here is stored: it's the core's rows, read.

import { type Db, stmt } from "../../data/db.ts";

/** A worker run of the ticket (its workers row: the configuration it ran on, when it started and ended), oldest first. */
export type Run = { epoch: number; route: string | null; started_at: number; ended_at: number | null };
export const runsOf = (db: Db, ticket: string): Run[] =>
  stmt(db, "SELECT epoch, route, started_at, ended_at FROM workers WHERE ticket = ? ORDER BY epoch").all(ticket) as Run[];

/** How many times a worker claimed the ticket: its runs, wherever they ran. */
export const claimsOf = (db: Db, ticket: string): number =>
  (stmt(db, "SELECT COUNT(*) AS n FROM events WHERE ticket = ? AND kind = 'claimed'").get(ticket) as { n: number }).n;

/** The ticket's events of these kinds, oldest first, payloads parsed. */
export function eventsOf(db: Db, ticket: string, kinds: string[]): { kind: string; at: number; p: Record<string, unknown> }[] {
  return (
    stmt(db, "SELECT kind, at, payload FROM events WHERE ticket = ? AND kind IN (SELECT value FROM json_each(?)) ORDER BY seq").all(
      ticket,
      JSON.stringify(kinds),
    ) as { kind: string; at: number; payload: string }[]
  ).map((r) => ({ kind: r.kind, at: r.at, p: JSON.parse(r.payload) as Record<string, unknown> }));
}

/** The pull request the ticket opened, if it did: its key, title, number, state, base build and when Radar first saw it. */
export type OwnPr = {
  key: string;
  title: string;
  number: number;
  state: string;
  url: string;
  base_build: string | null;
  repo: string | null;
};
export const prOf = (db: Db, ticket: string): OwnPr | undefined =>
  stmt(db, "SELECT key, title, number, state, url, base_build, repo FROM prs WHERE ticket = ? AND kind != 'review' LIMIT 1").get(ticket) as
    | OwnPr
    | undefined;

/** Pull requests in `repo` first seen in [from, to] whose title says they revert something (`Revert "…"`). */
export const revertsIn = (db: Db, repo: string | null, from: number, to: number): { key: string; title: string }[] =>
  stmt(
    db,
    "SELECT key, title FROM prs WHERE (? IS NULL OR repo = ?) AND created_at BETWEEN ? AND ? AND title LIKE 'Revert%' ORDER BY created_at",
  ).all(repo, repo, from, to) as { key: string; title: string }[];

/** Bug tickets filed in [from, to] as discovered from `ticket`: fixes its work needed. */
export const fixesOf = (db: Db, ticket: string, from: number, to: number): { id: string; title: string }[] =>
  stmt(
    db,
    `SELECT t.id, t.title FROM relations r JOIN tickets t ON t.id = r.dst
      WHERE r.src = ? AND r.kind = 'discovered_from' AND t.type = 'bug' AND t.created_at BETWEEN ? AND ? ORDER BY t.created_at`,
  ).all(ticket, from, to) as { id: string; title: string }[];

/** Done plan tickets (labelled `plan` and `ticket:<id>`) that ended since `since`: each with the ticket it planned. */
export const plansDone = (db: Db, since: number): { plan: string; ticket: string; handoff: string }[] =>
  stmt(
    db,
    `SELECT t.id AS plan, substr(l.value, 8) AS ticket, COALESCE(t.handoff, '') AS handoff
       FROM tickets t, json_each(t.labels) l
      WHERE t.status = 'done' AND t.updated_at >= ? AND l.value LIKE 'ticket:%'
        AND EXISTS (SELECT 1 FROM json_each(t.labels) p WHERE p.value = 'plan')`,
  ).all(since) as { plan: string; ticket: string; handoff: string }[];

/** Finished tickets with a profile and an outcome graded with `label` that's no longer pending: the pool the reference
 *  set is drawn from. */
export const finishedProfiled = (db: Db, label: string): string[] =>
  (
    stmt(
      db,
      `SELECT o.ticket FROM fit_outcomes o WHERE o.label = ? AND o.pending = 0
          AND EXISTS (SELECT 1 FROM fit_profiles p WHERE p.ticket = o.ticket) ORDER BY o.ended_at DESC`,
    ).all(label) as { ticket: string }[]
  ).map((r) => r.ticket);

/** Agent runs the conductor started since `since` with no routing decision (`route_chosen`) recorded within `within`
 *  ms of the start: each with its ticket, epoch, configuration and when it started. Script runs start no agent. */
export const runsWithoutChoice = (db: Db, since: number, within: number) =>
  stmt(
    db,
    `SELECT w.ticket, w.epoch, w.route, w.started_at,
            COALESCE((SELECT MAX(e.seq) FROM events e WHERE e.ticket = w.ticket), 0) AS seq
       FROM workers w
      WHERE w.started_at >= ? AND w.route IS NOT NULL AND w.route != 'script'
        AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ticket = w.ticket AND e.kind = 'route_chosen'
                         AND e.at BETWEEN w.started_at AND w.started_at + ?)
      ORDER BY w.started_at`,
  ).all(since, within) as { ticket: string; epoch: number; route: string; started_at: number; seq: number }[];

/** A routing decision as `route_chosen` records it (src/harness/routes.ts, RouteChoice): what the fit reads of it. */
export type LoggedChoice = { route: string; p: number | null; candidates: { route: string; estimate?: number; skipped?: string }[] };
/** The routing decisions logged since `since` (`route_chosen`), oldest first: each with its ticket and payload. */
export const routeChoices = (db: Db, since: number): { ticket: string; at: number; choice: LoggedChoice }[] =>
  (
    stmt(db, "SELECT ticket, at, payload FROM events WHERE kind = 'route_chosen' AND ticket IS NOT NULL AND at >= ? ORDER BY seq").all(
      since,
    ) as {
      ticket: string;
      at: number;
      payload: string;
    }[]
  ).map((r) => ({ ticket: r.ticket, at: r.at, choice: JSON.parse(r.payload) as LoggedChoice }));
