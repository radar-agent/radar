// The `review_runs` table. The review gate: one row per head reviewed (src/review/gate.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const ReviewRunRow = Type.Object({
  ticket: Type.String(),
  head: Type.String(),
  status: Type.String(),
  blocking: Type.Integer(),
  advisory: Type.Integer(),
  at: Type.Integer(),
  note: Nullable(Type.String()),
});
export type ReviewRunRow = Static<typeof ReviewRunRow>;
export type ReviewRunInsert = InsertOf<ReviewRunRow, "ticket" | "head" | "status" | "at">;
export type ReviewRunPatch = Partial<Omit<ReviewRunRow, "ticket" | "head">>;

export const table = defineTable({ name: "review_runs", row: ReviewRunRow, key: ["ticket", "head"] });

export const get = (db: Db, key: Pick<ReviewRunRow, "ticket" | "head">): ReviewRunRow | undefined => table.get(db, key);
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: ReviewRunInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: Pick<ReviewRunRow, "ticket" | "head">, p: ReviewRunPatch): number => table.patch(db, key, p);
export const remove = (db: Db, key: Pick<ReviewRunRow, "ticket" | "head">): number => table.remove(db, key);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
