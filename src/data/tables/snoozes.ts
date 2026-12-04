// The `snoozes` table. Snoozed inbox items.
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf } from "../table.ts";

export const SnoozeRow = Type.Object({
  kind: Type.String(),
  id: Type.String(),
  until: Type.Integer(),
  by: Type.String(),
});
export type SnoozeRow = Static<typeof SnoozeRow>;
export type SnoozeInsert = InsertOf<SnoozeRow, "kind" | "id" | "until" | "by">;
export type SnoozePatch = Partial<Omit<SnoozeRow, "kind" | "id">>;

export const table = defineTable({ name: "snoozes", row: SnoozeRow, key: ["kind", "id"] });

export const get = (db: Db, key: Pick<SnoozeRow, "kind" | "id">): SnoozeRow | undefined => table.get(db, key);
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: SnoozeInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: Pick<SnoozeRow, "kind" | "id">, p: SnoozePatch): number => table.patch(db, key, p);
export const remove = (db: Db, key: Pick<SnoozeRow, "kind" | "id">): number => table.remove(db, key);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Snoozes an item until `until`, or moves an existing snooze. */
export const upsert = (db: Db, r: SnoozeRow) =>
  stmt(
    db,
    "INSERT INTO snoozes (kind, id, until, by) VALUES (?,?,?,?) ON CONFLICT(kind, id) DO UPDATE SET until = excluded.until, by = excluded.by",
  ).run(r.kind, r.id, r.until, r.by);
