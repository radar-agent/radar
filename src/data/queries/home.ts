// Queries the home page (src/ui/home.ts) reads.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { ACCOUNT_SQL } from "../sql.ts";
import { Nullable } from "../table.ts";

/** Model requests and tokens since `since`, and active time as Insights counts it: each session's span, from its first
 *  request to the end of its last. */
export function usageSince(db: Db, since: number): { requests: number; tokens: number; ms: number } {
  const r = stmt(
    db,
    "SELECT COUNT(*) AS requests, COALESCE(SUM(input + cache_read + cache_write + output), 0) AS tokens FROM requests WHERE at >= ?",
  ).get(since) as { requests: number; tokens: number };
  const a = stmt(
    db,
    "SELECT COALESCE(SUM(span), 0) AS ms FROM (SELECT MAX(at + COALESCE(ms, 0)) - MIN(at) AS span FROM requests WHERE at >= ? GROUP BY session)",
  ).get(since) as { ms: number };
  return { requests: r.requests, tokens: r.tokens, ms: a.ms };
}

/** A worker running now, with its ticket's fields (labels parsed); `machine` is `local` when its row names none. */
export const RunningWorker = Type.Object({
  machine: Type.String(),
  ticket: Type.String(),
  route: Nullable(Type.String()),
  started_at: Type.Integer(),
  title: Type.String(),
  role: Nullable(Type.String()),
  repo: Nullable(Type.String()),
  type: Type.String(),
  labels: Type.Array(Type.String()),
  base: Nullable(Type.String()),
  stream: Nullable(Type.String()),
});
export type RunningWorker = Static<typeof RunningWorker>;
export function runningWorkers(db: Db, local: string): RunningWorker[] {
  const rows = stmt(
    db,
    `SELECT COALESCE(w.machine, ?) AS machine, w.ticket, w.route, w.started_at, t.title, t.role, t.repo, t.type, t.labels, t.base, t.stream
       FROM workers w JOIN tickets t ON t.id = w.ticket AND t.claim_epoch = w.epoch WHERE w.ended_at IS NULL AND t.status = 'in_progress' ORDER BY w.started_at`,
  ).all(local) as (Omit<RunningWorker, "labels"> & { labels: string })[];
  return rows.map((r) => ({ ...r, labels: JSON.parse(r.labels) as string[] }));
}

/** Each machine's name and when it was last heard from. */
export function machinesLastSeen(db: Db): { name: string; last_seen: number | null }[] {
  return stmt(db, "SELECT name, last_seen FROM machines").all() as { name: string; last_seen: number | null }[];
}

/** Broken invariants since `since`, newest first (payload as stored). */
export function invariantsBrokenSince(db: Db, since: number): { at: number; payload: string }[] {
  return stmt(db, "SELECT at, payload FROM events WHERE kind = 'invariant_broken' AND at > ? ORDER BY seq DESC").all(since) as {
    at: number;
    payload: string;
  }[];
}

/** The connections agents exited on since `since`. */
export function exitAccountsSince(db: Db, since: number): string[] {
  return (
    stmt(db, `SELECT DISTINCT ${ACCOUNT_SQL} AS a FROM events WHERE kind = 'agent_exit' AND at > ?`).all(since) as { a: string }[]
  ).map((r) => r.a);
}
