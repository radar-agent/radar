// The `deltas` table. Changes the sleep pass proposed or applied (src/learn/sleep.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const DeltaRow = Type.Object({
  id: Type.Integer(),
  run: Type.String(),
  op: Type.String(),
  target: Nullable(Type.String()),
  payload: Type.Record(Type.String(), Type.Unknown()),
  evidence: Type.Array(Type.Unknown()),
  status: Type.String(),
  created_at: Type.Integer(),
});
export type DeltaRow = Static<typeof DeltaRow>;
export type DeltaInsert = InsertOf<DeltaRow, "run" | "op" | "created_at">;
export type DeltaPatch = Partial<Omit<DeltaRow, "id">>;

export const table = defineTable({ name: "deltas", row: DeltaRow, key: ["id"], json: ["payload", "evidence"] });

export const get = (db: Db, id: number): DeltaRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: DeltaInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: number, p: DeltaPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: number): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
