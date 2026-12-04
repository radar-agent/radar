// The `assignments` table. Work handed to a worker machine (src/node/assign.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const AssignmentRow = Type.Object({
  ticket: Type.String(),
  epoch: Type.Integer(),
  machine: Type.String(),
  start_sha: Nullable(Type.String()),
  created_at: Type.Integer(),
  picked_at: Nullable(Type.Integer()),
  spend_limit: Nullable(Type.Number()),
});
export type AssignmentRow = Static<typeof AssignmentRow>;
export type AssignmentInsert = InsertOf<AssignmentRow, "ticket" | "epoch" | "machine" | "created_at">;
export type AssignmentPatch = Partial<Omit<AssignmentRow, "ticket" | "epoch">>;

export const table = defineTable({ name: "assignments", row: AssignmentRow, key: ["ticket", "epoch"] });

export const get = (db: Db, key: Pick<AssignmentRow, "ticket" | "epoch">): AssignmentRow | undefined => table.get(db, key);
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: AssignmentInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: Pick<AssignmentRow, "ticket" | "epoch">, p: AssignmentPatch): number => table.patch(db, key, p);
export const remove = (db: Db, key: Pick<AssignmentRow, "ticket" | "epoch">): number => table.remove(db, key);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
