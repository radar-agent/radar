// Reads shaped for the lead's briefing (src/context/situation.ts): problems worth raising and "since you last talked".

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";

export const FailedInstall = Type.Object({ idx: Type.Integer(), deps_error: Type.String(), deps_error_at: Type.Integer() });
export type FailedInstall = Static<typeof FailedInstall>;

/** A repo's checkouts whose last dependency install failed, latest first. */
export const failedInstalls = (db: Db, repo: string): FailedInstall[] =>
  stmt(db, "SELECT idx, deps_error, deps_error_at FROM slots WHERE repo = ? AND deps_error IS NOT NULL ORDER BY deps_error_at DESC").all(
    repo,
  ) as FailedInstall[];

export const JobRun = Type.Object({ at: Type.Integer(), status: Type.String(), note: Type.String() });
export type JobRun = Static<typeof JobRun>;

/** A job's latest run. */
export const lastJobRun = (db: Db, job: string): JobRun | undefined =>
  stmt(db, "SELECT at, status, note FROM job_runs WHERE job = ? ORDER BY at DESC LIMIT 1").get(job) as JobRun | undefined;

/** The latest workers_held event's payload, parsed. */
export function lastHold(db: Db): { until: number; why: string; account?: string } | null {
  const held = stmt(db, "SELECT payload FROM events WHERE kind = 'workers_held' ORDER BY seq DESC LIMIT 1").get() as
    | { payload: string }
    | undefined;
  return held ? (JSON.parse(held.payload) as { until: number; why: string; account?: string }) : null;
}

/** The seq of the latest event of `kind`, or null when there's none. */
export const lastSeqOf = (db: Db, kind: string): number | null =>
  (stmt(db, "SELECT MAX(seq) AS n FROM events WHERE kind = ?").get(kind) as { n: number | null }).n;

export const Leak = Type.Object({ name: Type.String(), at: Type.Integer(), ticket: Type.Union([Type.String(), Type.Null()]) });
export type Leak = Static<typeof Leak>;

/** Secrets an agent saw that haven't been set again or deleted since. */
export const openLeaks = (db: Db): Leak[] =>
  stmt(
    db,
    `SELECT json_extract(e.payload, '$.name') AS name, MAX(e.at) AS at, e.ticket FROM events e WHERE e.kind = 'secret_exposed'
     AND NOT EXISTS (SELECT 1 FROM secrets s WHERE s.name = json_extract(e.payload, '$.name') AND s.set_at > e.at)
     AND NOT EXISTS (SELECT 1 FROM events d WHERE d.kind IN ('secret_deleted','secret_set') AND d.seq > e.seq
                     AND json_extract(d.payload, '$.name') = json_extract(e.payload, '$.name'))
     GROUP BY name`,
  ).all() as Leak[];

export const SickCheckout = Type.Object({ machine: Type.String(), repo: Type.String(), step: Type.String(), retry_at: Type.Integer() });
export type SickCheckout = Static<typeof SickCheckout>;

/** Machines ruled out for a repo until a retry after `now`, latest first. */
export const sickCheckouts = (db: Db, now: number): SickCheckout[] =>
  stmt(db, "SELECT machine, repo, step, retry_at FROM repo_health WHERE retry_at > ? ORDER BY at DESC").all(now) as SickCheckout[];

export const TicketBrief = Type.Object({ id: Type.String(), title: Type.String(), priority: Type.Integer() });
export type TicketBrief = Static<typeof TicketBrief>;

/** Tickets finished since `since`, latest first. */
export const doneSince = (db: Db, since: number): TicketBrief[] =>
  stmt(db, "SELECT id, title, priority FROM tickets WHERE status = 'done' AND updated_at > ? ORDER BY updated_at DESC").all(
    since,
  ) as TicketBrief[];

/** Tickets that failed (or are retrying) since `since`, latest first. */
export const failedSince = (db: Db, since: number): TicketBrief[] =>
  stmt(db, "SELECT id, title, priority FROM tickets WHERE last_error IS NOT NULL AND updated_at > ? ORDER BY updated_at DESC").all(
    since,
  ) as TicketBrief[];

/** Asks answered since `since`. */
export const answeredSince = (db: Db, since: number): number =>
  (stmt(db, "SELECT COUNT(*) AS n FROM asks WHERE answered_at > ?").get(since) as { n: number }).n;
