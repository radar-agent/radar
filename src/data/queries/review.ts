// Queries for the review gate and the loop's learning (src/review/gate.ts, src/review/learn.ts): the findings ledger,
// mistake classes confirmed across tickets, recent outcomes, and the per-role loop metrics.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";

export const DecidedFindingRow = Type.Object({
  id: Type.String(),
  path: Type.String(),
  line: Nullable(Type.Integer()),
  kind: Type.String(),
  summary: Type.String(),
  outcome: Type.String(),
  outcome_why: Nullable(Type.String()),
  fingerprint: Type.String(),
});
export type DecidedFindingRow = Static<typeof DecidedFindingRow>;

/** The ticket's findings that have an outcome, oldest first. */
export const decidedFindingRows = (db: Db, ticket: string): DecidedFindingRow[] =>
  stmt(
    db,
    "SELECT id, path, line, kind, summary, outcome, outcome_why, fingerprint FROM findings WHERE ticket = ? AND outcome IS NOT NULL ORDER BY created_at",
  ).all(ticket) as DecidedFindingRow[];

export const LedgerRow = Type.Object({
  id: Type.String(),
  path: Type.String(),
  line: Nullable(Type.Integer()),
  kind: Type.String(),
  summary: Type.String(),
  verdict: Type.String(),
  round: Nullable(Type.Integer()),
  outcome: Nullable(Type.String()),
  outcome_why: Nullable(Type.String()),
});
export type LedgerRow = Static<typeof LedgerRow>;

/** Every finding on the ticket, oldest first: what a step-back reads. */
export const findingLedger = (db: Db, ticket: string): LedgerRow[] =>
  stmt(
    db,
    "SELECT id, path, line, kind, summary, verdict, round, outcome, outcome_why FROM findings WHERE ticket = ? ORDER BY created_at",
  ).all(ticket) as LedgerRow[];

export const OpenFindingRow = Type.Object({
  id: Type.String(),
  path: Type.String(),
  line: Nullable(Type.Integer()),
  summary: Type.String(),
});
export type OpenFindingRow = Static<typeof OpenFindingRow>;

/** Blocking findings handed to a round that have no outcome yet. */
export const openFindingRows = (db: Db, ticket: string): OpenFindingRow[] =>
  stmt(db, "SELECT id, path, line, summary FROM findings WHERE ticket = ? AND blocking = 1 AND outcome IS NULL AND round IS NOT NULL").all(
    ticket,
  ) as OpenFindingRow[];

export const ClassedFindingRow = Type.Object({ class: Type.String(), ticket: Type.String(), summary: Type.String(), id: Type.String() });
export type ClassedFindingRow = Static<typeof ClassedFindingRow>;

/** Confirmed findings with a class, created after `since`. */
export const confirmedClassedFindings = (db: Db, since: number): ClassedFindingRow[] =>
  stmt(
    db,
    "SELECT class, ticket, summary, id FROM findings WHERE class IS NOT NULL AND class != '' AND verdict = 'confirmed' AND created_at > ?",
  ).all(since) as ClassedFindingRow[];

/** Whether a class has already been learned (a class_learned event names it). */
export const classLearned = (db: Db, cls: string): boolean =>
  stmt(db, "SELECT 1 FROM events WHERE kind = 'class_learned' AND json_extract(payload, '$.class') = ?").get(cls) !== undefined;

/** How the last 30 code tickets updated after `since` ended. */
export const recentCodeOutcomes = (db: Db, since: number): { outcome: string | null }[] =>
  stmt(
    db,
    "SELECT outcome FROM tickets WHERE repo IS NOT NULL AND updated_at > ? AND status IN ('done','review','todo','backlog','cancelled') ORDER BY updated_at DESC LIMIT 30",
  ).all(since) as { outcome: string | null }[];

// The loop metrics, per role. A ticket's role is the one its latest run ran as (src/tasks/stage-roles.ts), else its
// own, else coder with a repo and researcher without.
const ROLE_OF =
  "COALESCE((SELECT w.role FROM workers w WHERE w.ticket = t.id AND w.role IS NOT NULL ORDER BY w.epoch DESC LIMIT 1), t.role, CASE WHEN t.repo IS NULL THEN 'researcher' ELSE 'coder' END)";

/** The roles of tickets updated after `since`. */
export const rolesSince = (db: Db, since: number): { role: string }[] =>
  stmt(db, `SELECT DISTINCT ${ROLE_OF} AS role FROM tickets t WHERE t.updated_at > ?`).all(since) as { role: string }[];

const n = (db: Db, sql: string, ...a: (string | number)[]) => (stmt(db, sql).get(...a) as { n: number }).n;

/** Tickets of the role in review or done, updated after `since`. */
export const roleTickets = (db: Db, role: string, since: number): number =>
  n(db, `SELECT COUNT(*) AS n FROM tickets t WHERE ${ROLE_OF} = ? AND t.updated_at > ? AND t.status IN ('review','done')`, role, since);

/** What the role's runs cost after `since`. */
export const roleCost = (db: Db, role: string, since: number): number =>
  (
    stmt(
      db,
      `SELECT COALESCE(SUM(u.cost_usd), 0) AS usd FROM usage u JOIN tickets t ON t.id = u.ticket WHERE ${ROLE_OF} = ? AND u.at > ?`,
    ).get(role, since) as { usd: number }
  ).usd;

/** The role's reviews after `since`, and how many blocked (null when there were none). */
export const roleReviews = (db: Db, role: string, since: number): { n: number; blocked: number } =>
  stmt(
    db,
    `SELECT COUNT(*) AS n, SUM(r.status = 'blocked') AS blocked FROM review_runs r JOIN tickets t ON t.id = r.ticket WHERE ${ROLE_OF} = ? AND r.at > ?`,
  ).get(role, since) as { n: number; blocked: number };

/** The role's findings after `since`: repeats, outcomes, fixes and verifier rejections (sums are null with none). */
export const roleFindings = (
  db: Db,
  role: string,
  since: number,
): { n: number; repeat: number; outcomes: number; fixed: number; rejected: number } =>
  stmt(
    db,
    `SELECT COUNT(*) AS n,
         SUM(EXISTS (SELECT 1 FROM findings g WHERE g.ticket = f.ticket AND g.fingerprint = f.fingerprint AND g.created_at < f.created_at)) AS repeat,
         SUM(f.blocking = 1 AND f.outcome IS NOT NULL) AS outcomes, SUM(f.blocking = 1 AND f.outcome = 'fixed') AS fixed,
         SUM(f.verdict = 'rejected') AS rejected
       FROM findings f JOIN tickets t ON t.id = f.ticket WHERE ${ROLE_OF} = ? AND f.created_at > ?`,
  ).get(role, since) as { n: number; repeat: number; outcomes: number; fixed: number; rejected: number };

/** Events of `kind` on the role's tickets after `since`. */
export const roleEvents = (db: Db, kind: string, role: string, since: number): number =>
  n(
    db,
    `SELECT COUNT(*) AS n FROM events e JOIN tickets t ON t.id = e.ticket WHERE e.kind = ? AND ${ROLE_OF} = ? AND e.at > ?`,
    kind,
    role,
    since,
  );

/** Runs of the role's tickets that ended with outcome `o` after `since`. */
export const roleOutcomes = (db: Db, o: string, role: string, since: number): number =>
  n(
    db,
    `SELECT COUNT(*) AS n FROM events e JOIN tickets t ON t.id = e.ticket WHERE e.kind = 'outcome' AND json_extract(e.payload, '$.outcome') = ? AND ${ROLE_OF} = ? AND e.at > ?`,
    o,
    role,
    since,
  );

/** The role's proposals the lead rejected after `since`. */
export const roleProposalsRejected = (db: Db, role: string, since: number): number =>
  n(
    db,
    `SELECT COUNT(*) AS n FROM events e JOIN tickets t ON t.id = e.ticket WHERE e.kind = 'proposal_decided' AND json_extract(e.payload, '$.accepted') = 0 AND ${ROLE_OF} = ? AND e.at > ?`,
    role,
    since,
  );

/** The role's runs the stuck detector stopped after `since`. */
export const roleRestarts = (db: Db, role: string, since: number): number =>
  n(
    db,
    `SELECT COUNT(*) AS n FROM events e JOIN tickets t ON t.id = e.ticket WHERE e.kind = 'stuck' AND json_extract(e.payload, '$.action') = 'stop' AND ${ROLE_OF} = ? AND e.at > ?`,
    role,
    since,
  );

/** Tickets in review whose last word is that no reviewer could run (`review_waiting`): nothing has moved them since. */
export function waitingForReviewer(db: Db): string[] {
  return (
    stmt(
      db,
      `SELECT t.id FROM tickets t WHERE t.status = 'review' AND (
         SELECT kind FROM events e WHERE e.ticket = t.id AND e.kind IN ('review_waiting', 'review_retry', 'status', 'claimed', 'released')
         ORDER BY e.seq DESC LIMIT 1) = 'review_waiting'`,
    ).all() as { id: string }[]
  ).map((r) => r.id);
}
