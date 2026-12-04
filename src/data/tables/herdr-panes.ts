// The `herdr_panes` table. Every Herdr pane Radar opened (a worker's, a scheduled job's, a worker machine's viewer),
// recorded before anything runs in it, so the conductor's sweep (src/herdr/panes.ts) can close it once its owner ended.
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const HerdrPaneRow = Type.Object({
  id: Type.Integer(),
  pane_id: Type.String(),
  workspace_id: Type.String(),
  tab_id: Nullable(Type.String()),
  terminal_id: Nullable(Type.String()),
  label: Nullable(Type.String()),
  kind: Type.String(),
  ticket: Nullable(Type.String()),
  epoch: Nullable(Type.Integer()),
  job: Nullable(Type.String()),
  opened_at: Type.Integer(),
  owner_ended_at: Nullable(Type.Integer()),
  closed_at: Nullable(Type.Integer()),
  closed_how: Nullable(Type.String()),
  close_error: Nullable(Type.String()),
  close_tries: Type.Integer(),
  retry_at: Nullable(Type.Integer()),
});
export type HerdrPaneRow = Static<typeof HerdrPaneRow>;
export type HerdrPaneInsert = InsertOf<HerdrPaneRow, "pane_id" | "workspace_id" | "kind" | "opened_at">;
export type HerdrPanePatch = Partial<Omit<HerdrPaneRow, "id">>;

export const table = defineTable({ name: "herdr_panes", row: HerdrPaneRow, key: ["id"] });

export const get = (db: Db, id: number): HerdrPaneRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const patch = (db: Db, id: number, p: HerdrPanePatch): number => table.patch(db, { id }, p);
export const patchWhere = table.patchWhere;

/** Records a pane; returns its row id. */
export function insert(db: Db, row: HerdrPaneInsert): number {
  return Number(table.insert(db, row).lastInsertRowid);
}

/** Panes not yet closed, oldest first. */
export const open = (db: Db): HerdrPaneRow[] => table.list(db, { closed_at: null }, { order: [["opened_at", "asc"]] });

/** Marks a pane closed (the first close recorded stands). */
export function close(db: Db, id: number, how: string, now: number): void {
  stmt(db, "UPDATE herdr_panes SET closed_at = ?, closed_how = ?, retry_at = NULL WHERE id = ? AND closed_at IS NULL").run(now, how, id);
}

/** Forgets panes closed before `before` (their history is in the logs); returns how many. Open ones are always kept. */
export function pruneClosed(db: Db, before: number): number {
  return Number(stmt(db, "DELETE FROM herdr_panes WHERE closed_at IS NOT NULL AND closed_at < ?").run(before).changes);
}

/** A close that failed: keeps the pane open, with the error, and when to try again. */
export function closeFailed(db: Db, id: number, error: string, retryAt: number): void {
  stmt(db, "UPDATE herdr_panes SET close_error = ?, close_tries = close_tries + 1, retry_at = ? WHERE id = ? AND closed_at IS NULL").run(
    error,
    retryAt,
    id,
  );
}
