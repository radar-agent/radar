// Queries the UI server (src/ui/server.ts) answers its API with.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";

/** Runs, tokens and cost by harness and role, costliest first (the /api/usage rows, as they come). */
export function usageByHarnessRole(db: Db): Record<string, unknown>[] {
  return stmt(
    db,
    `SELECT harness, role, COUNT(*) AS runs, SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cache_read,
       ROUND(SUM(cost_usd), 4) AS usd, ROUND(AVG(context_tokens)) AS avg_context FROM usage GROUP BY harness, role ORDER BY usd DESC`,
  ).all() as Record<string, unknown>[];
}

/** The event log's last seq (0 when it's empty): the UI's change signal. */
export function lastEventSeq(db: Db): number {
  return (stmt(db, "SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;
}

/** Workers on in-progress tickets, oldest first, with their machine (`local` when the row names none). */
export const MachineWorker = Type.Object({
  machine: Type.String(),
  ticket: Type.String(),
  route: Nullable(Type.String()),
  started_at: Type.Integer(),
  title: Type.String(),
});
export type MachineWorker = Static<typeof MachineWorker>;
export function machineWorkers(db: Db): MachineWorker[] {
  return stmt(
    db,
    "SELECT COALESCE(w.machine, 'local') AS machine, w.ticket, w.route, w.started_at, t.title FROM workers w JOIN tickets t ON t.id = w.ticket AND t.claim_epoch = w.epoch WHERE t.status = 'in_progress' AND t.claimed_by IS NOT NULL ORDER BY w.started_at",
  ).all() as MachineWorker[];
}

/** Checkouts per machine and repo, and how many are leased. */
export function slotCounts(db: Db): { machine: string; repo: string; n: number; busy: number }[] {
  return stmt(db, "SELECT machine, repo, COUNT(*) AS n, SUM(state = 'leased') AS busy FROM slots GROUP BY machine, repo").all() as {
    machine: string;
    repo: string;
    n: number;
    busy: number;
  }[];
}
