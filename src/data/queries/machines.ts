// Queries for src/machines/: the runs on each machine, its health and its vitals, read across tables.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";

/** The ids of tickets running now on `machine` (their current claim's worker is there). */
export function machineRunning(db: Db, machine: string): string[] {
  return (
    stmt(
      db,
      "SELECT t.id FROM workers w JOIN tickets t ON t.id = w.ticket AND t.claim_epoch = w.epoch WHERE w.machine = ? AND t.status = 'in_progress'",
    ).all(machine) as { id: string }[]
  ).map((x) => x.id);
}

export const MachineLoad = Type.Object({ machine: Type.String(), n: Type.Integer() });
export type MachineLoad = Static<typeof MachineLoad>;

/** Workers running now, counted by machine (a worker with no machine is `local`'s). */
export function runningByMachine(db: Db): MachineLoad[] {
  return stmt(
    db,
    "SELECT COALESCE(w.machine, 'local') AS machine, COUNT(*) AS n FROM workers w JOIN tickets t ON t.id = w.ticket AND t.claim_epoch = w.epoch WHERE t.status = 'in_progress' GROUP BY 1",
  ).all() as MachineLoad[];
}

/** Docker prunes since `since`, newest first, at most `limit`: each one's time and its event payload (JSON text). */
export function recentDockerPrunes(db: Db, since: number, limit: number): { at: number; payload: string }[] {
  return stmt(db, "SELECT at, payload FROM events WHERE kind = 'docker_pruned' AND at > ? ORDER BY seq DESC LIMIT ?").all(since, limit) as {
    at: number;
    payload: string;
  }[];
}
