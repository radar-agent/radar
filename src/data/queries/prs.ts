// Reads the PR follower (src/prs/prs.ts, rounds.ts, stepback.ts) makes across tables: rounds in the event log,
// the tickets tied to a PR, and the step-back counting window.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";

/** Rounds a worker has run on a PR, all told (`pr_round` events). */
export const roundsRun = (db: Db, pr: string): number =>
  (stmt(db, "SELECT COUNT(*) AS n FROM events WHERE kind = 'pr_round' AND json_extract(payload, '$.pr') = ?").get(pr) as { n: number }).n;

/** The head and words of the PR's last "ready" announcement (`pr_settled`), if it had one. */
export const lastSettled = (db: Db, pr: string): { head: string | null; waiting: string | null } | undefined =>
  stmt(
    db,
    "SELECT json_extract(payload, '$.head') AS head, json_extract(payload, '$.waiting') AS waiting FROM events WHERE kind = 'pr_settled' AND json_extract(payload, '$.pr') = ? ORDER BY seq DESC LIMIT 1",
  ).get(pr) as { head: string | null; waiting: string | null } | undefined;

/** Who queued the ticket's latest round by hand (`pr_round_queued` with a `by`); null when the follower queued it, and
 *  undefined when none was queued. */
export const lastRoundQueuedBy = (db: Db, ticket: string): string | null | undefined =>
  (
    stmt(
      db,
      "SELECT json_extract(payload, '$.by') AS by FROM events WHERE ticket = ? AND kind = 'pr_round_queued' ORDER BY seq DESC LIMIT 1",
    ).get(ticket) as { by: string | null } | undefined
  )?.by;

/** The open step-back ticket for a PR (labelled `pr:<key>`), if one is waiting or running. */
export const openStepBack = (db: Db, pr: string): string | null =>
  (
    stmt(
      db,
      "SELECT id FROM tickets WHERE role = 'stepback' AND status IN ('backlog','todo','in_progress','review') AND labels LIKE ? ORDER BY created_at DESC LIMIT 1",
    ).get(`%"pr:${pr}"%`) as { id: string } | undefined
  )?.id ?? null;

/** When the PR's step-back window starts: its last step-back, or the decision on (or cancelling of) one; 0 if never. */
export const stepBackSince = (db: Db, pr: string): number =>
  (
    stmt(
      db,
      `SELECT MAX(COALESCE((SELECT MAX(at) FROM events WHERE kind = 'pr_stepback' AND json_extract(payload, '$.pr') = ?), 0),
                COALESCE((SELECT MAX(e.at) FROM events e JOIN tickets t ON t.id = e.ticket
                          WHERE t.role = 'stepback' AND t.labels LIKE ?
                            AND (e.kind = 'proposal_decided' OR (e.kind IN ('status', 'released') AND json_extract(e.payload, '$.to') = 'cancelled'))), 0)) AS at`,
    ).get(pr, `%"pr:${pr}"%`) as { at: number }
  ).at;

/** Rounds the follower ran on a PR since `since` (a round queued by hand, `hand`, isn't counted). */
export const followerRoundsSince = (db: Db, pr: string, since: number): number =>
  (
    stmt(
      db,
      "SELECT COUNT(*) AS n FROM events WHERE kind = 'pr_round' AND json_extract(payload, '$.pr') = ? AND at > ? AND json_extract(payload, '$.hand') IS NULL",
    ).get(pr, since) as { n: number }
  ).n;

export const BranchTicket = Type.Object({ id: Type.String(), title: Type.String(), branch: Type.String(), status: Type.String() });
export type BranchTicket = Static<typeof BranchTicket>;

/** A repo's open (todo, backlog, review) tickets that work on a branch of their own. */
export const openTicketsWithBranch = (db: Db, repo: string): BranchTicket[] =>
  stmt(
    db,
    "SELECT id, title, branch, status FROM tickets WHERE repo = ? AND status IN ('todo','backlog','review') AND branch IS NOT NULL",
  ).all(repo) as BranchTicket[];

export const TicketTitle = Type.Object({ id: Type.String(), title: Type.String() });
export type TicketTitle = Static<typeof TicketTitle>;

/** A repo's open (backlog, todo, review) tickets, most recently updated first. */
export const openTicketsInRepo = (db: Db, repo: string): TicketTitle[] =>
  stmt(db, "SELECT id, title FROM tickets WHERE repo = ? AND status IN ('backlog','todo','review') ORDER BY updated_at DESC").all(
    repo,
  ) as TicketTitle[];

export const TicketSummary = Type.Object({ id: Type.String(), title: Type.String(), status: Type.String() });
export type TicketSummary = Static<typeof TicketSummary>;

/** A ticket's id, title and status (what `radar pr sync --dry-run` shows next to each PR). */
export const ticketSummary = (db: Db, id: string): TicketSummary | undefined =>
  stmt(db, "SELECT id, title, status FROM tickets WHERE id = ?").get(id) as TicketSummary | undefined;

/** Queued (todo) tickets of a PR: its own ticket, or a step-back labelled with it. */
export const queuedForPr = (db: Db, ticket: string, pr: string): { id: string }[] =>
  stmt(db, "SELECT id FROM tickets WHERE status = 'todo' AND (id = ? OR (role = 'stepback' AND labels LIKE ?))").all(
    ticket,
    `%"pr:${pr}"%`,
  ) as {
    id: string;
  }[];

/** Step-backs on a PR parked in the backlog. */
export const parkedStepBacks = (db: Db, pr: string): { id: string }[] =>
  stmt(db, "SELECT id FROM tickets WHERE status = 'backlog' AND role = 'stepback' AND labels LIKE ?").all(`%"pr:${pr}"%`) as {
    id: string;
  }[];

/** A consistent copy of the whole database at `path` (VACUUM INTO): what a dry run works on. */
export const copyDatabase = (db: Db, path: string): void => {
  db.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
};
