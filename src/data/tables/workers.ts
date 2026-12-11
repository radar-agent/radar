// The `workers` table. One row per claim that got a process, so the conductor can find and tidy its tab.
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const WorkerRow = Type.Object({
  ticket: Type.String(),
  epoch: Type.Integer(),
  tab_id: Nullable(Type.String()),
  pane_id: Nullable(Type.String()),
  cwd: Type.String(),
  started_at: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
  outcome: Nullable(Type.String()),
  tab_closed: Type.Integer(),
  route: Nullable(Type.String()),
  account: Nullable(Type.String()),
  machine: Nullable(Type.String()),
  /** The version of its role the run ran as (src/roles/roles.ts variants), when an advisor chose one. */
  variant: Nullable(Type.String()),
  /** The role, stage and workflow (name@version) the run ran as (src/tasks/stage-roles.ts). */
  role: Nullable(Type.String()),
  stage: Nullable(Type.String()),
  workflow: Nullable(Type.String()),
});
export type WorkerRow = Static<typeof WorkerRow>;
export type WorkerInsert = InsertOf<WorkerRow, "ticket" | "epoch" | "cwd" | "started_at">;
export type WorkerPatch = Partial<Omit<WorkerRow, "ticket" | "epoch">>;

export const table = defineTable({ name: "workers", row: WorkerRow, key: ["ticket", "epoch"] });

export const get = (db: Db, key: Pick<WorkerRow, "ticket" | "epoch">): WorkerRow | undefined => table.get(db, key);
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: WorkerInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: Pick<WorkerRow, "ticket" | "epoch">, p: WorkerPatch): number => table.patch(db, key, p);
export const remove = (db: Db, key: Pick<WorkerRow, "ticket" | "epoch">): number => table.remove(db, key);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** A ticket's newest run (its highest epoch), ended or not. */
export function latest(db: Db, ticket: string): WorkerRow | undefined {
  return stmt(db, "SELECT * FROM workers WHERE ticket = ? ORDER BY epoch DESC LIMIT 1").get(ticket) as WorkerRow | undefined;
}

/** Marks a run ended, keeping the first end time and outcome recorded (a later report doesn't overwrite them). */
export function end(db: Db, ticket: string, epoch: number, outcome: string, now: number): void {
  stmt(db, "UPDATE workers SET ended_at = COALESCE(ended_at, ?), outcome = COALESCE(outcome, ?) WHERE ticket = ? AND epoch = ?").run(
    now,
    outcome,
    ticket,
    epoch,
  );
}

/** Ended runs whose tab or pane is still open past their grace and that no recorded pane covers (src/herdr/panes.ts
 *  sweeps those): `doneBefore` for a run whose outcome is one of `clean`, `failedBefore` for the rest. */
export function endedWithOpenTabs(
  db: Db,
  doneBefore: number,
  failedBefore: number,
  clean: readonly string[],
): Pick<WorkerRow, "ticket" | "epoch" | "tab_id" | "pane_id">[] {
  return stmt(
    db,
    `SELECT ticket, epoch, tab_id, pane_id FROM workers WHERE ended_at IS NOT NULL AND tab_closed = 0 AND (tab_id IS NOT NULL OR pane_id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM herdr_panes p WHERE p.kind = 'worker' AND p.ticket = workers.ticket AND p.epoch = workers.epoch)
       AND ended_at < CASE WHEN outcome IN (SELECT value FROM json_each(?)) THEN ? ELSE ? END`,
  ).all(JSON.stringify(clean), doneBefore, failedBefore) as Pick<WorkerRow, "ticket" | "epoch" | "tab_id" | "pane_id">[];
}

/** Whether the run is still going on this machine (not ended, not on a worker machine). */
export function runningHere(db: Db, ticket: string, epoch: number): boolean {
  return (
    stmt(db, "SELECT 1 FROM workers WHERE ticket = ? AND epoch = ? AND ended_at IS NULL AND COALESCE(machine, 'local') = 'local'").get(
      ticket,
      epoch,
    ) !== undefined
  );
}

/** The tab ids of workers whose tab is still open. */
export function openTabIds(db: Db): string[] {
  return (stmt(db, "SELECT tab_id FROM workers WHERE tab_closed = 0 AND tab_id IS NOT NULL").all() as { tab_id: string }[]).map(
    (w) => w.tab_id,
  );
}
