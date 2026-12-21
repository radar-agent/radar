// Queries for src/machines/: the runs on each machine, its health and its vitals, read across tables.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";

/** The ids of tickets running now on `machine` (their current claim's worker is there). */
export function machineRunning(db: Db, machine: string): string[] {
  return (
    stmt(
      db,
      "SELECT t.id FROM workers w JOIN tickets t ON t.id = w.ticket AND t.claim_epoch = w.epoch WHERE w.machine = ? AND t.status = 'in_progress' AND t.claimed_by IS NOT NULL",
    ).all(machine) as { id: string }[]
  ).map((x) => x.id);
}

export const MachineLoad = Type.Object({ machine: Type.String(), n: Type.Integer() });
export type MachineLoad = Static<typeof MachineLoad>;

/** Workers running now, counted by machine (a worker with no machine is `local`'s). */
export function runningByMachine(db: Db): MachineLoad[] {
  return stmt(
    db,
    "SELECT COALESCE(w.machine, 'local') AS machine, COUNT(*) AS n FROM workers w JOIN tickets t ON t.id = w.ticket AND t.claim_epoch = w.epoch WHERE t.status = 'in_progress' AND t.claimed_by IS NOT NULL GROUP BY 1",
  ).all() as MachineLoad[];
}

/** Docker prunes since `since`, newest first, at most `limit`: each one's time and its event payload (JSON text). */
export function recentDockerPrunes(db: Db, since: number, limit: number): { at: number; payload: string }[] {
  return stmt(db, "SELECT at, payload FROM events WHERE kind = 'docker_pruned' AND at > ? ORDER BY seq DESC LIMIT ?").all(since, limit) as {
    at: number;
    payload: string;
  }[];
}

/** The ticket whose checkout last failed a step on `machine` for `repo` (its `setup_failed` event), or null. */
export function lastSetupFailure(db: Db, machine: string, repo: string): string | null {
  const r = stmt(
    db,
    "SELECT ticket FROM events WHERE kind = 'setup_failed' AND json_extract(payload, '$.machine') = ? AND json_extract(payload, '$.repo') = ? ORDER BY seq DESC LIMIT 1",
  ).get(machine, repo) as { ticket: string | null } | undefined;
  return r?.ticket ?? null;
}

/** How many times `ticket`'s checkout failed a step since `since`. */
export function setupFailuresOf(db: Db, ticket: string, since: number): number {
  return (
    stmt(db, "SELECT COUNT(*) AS n FROM events WHERE kind = 'setup_failed' AND ticket = ? AND at > ?").get(ticket, since) as { n: number }
  ).n;
}

/** How many different tickets other than `except` had a checkout fail a step on `machine` for `repo` since the repo
 *  last readied a checkout there or was rechecked (its last `setup_recovered` or `setup_recheck`). */
export function setupFailingTickets(db: Db, machine: string, repo: string, except: string): number {
  return (
    stmt(
      db,
      `SELECT COUNT(DISTINCT ticket) AS n FROM events
         WHERE kind = 'setup_failed' AND json_extract(payload, '$.machine') = ? AND json_extract(payload, '$.repo') = ? AND ticket != ?
           AND seq > COALESCE((SELECT MAX(seq) FROM events WHERE kind IN ('setup_recovered', 'setup_recheck')
             AND json_extract(payload, '$.machine') = ? AND COALESCE(json_extract(payload, '$.repo'), ?) = ?), 0)`,
    ).get(machine, repo, except, machine, repo, repo) as { n: number }
  ).n;
}

/** Runs of `repo`'s tickets going now on `machine` that started at or after `since`. */
export function repoRunsSince(db: Db, machine: string, repo: string, since: number): number {
  return (
    stmt(
      db,
      `SELECT COUNT(*) AS n FROM workers w JOIN tickets t ON t.id = w.ticket AND t.claim_epoch = w.epoch
         WHERE COALESCE(w.machine, 'local') = ? AND t.repo = ? AND t.status = 'in_progress' AND t.claimed_by IS NOT NULL AND w.started_at >= ?`,
    ).get(machine, repo, since) as { n: number }
  ).n;
}
