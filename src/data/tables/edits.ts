// The `edits` table. Before/after edits the person made, mined by the sleep pass (src/learn/).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const EditRow = Type.Object({
  id: Type.String(),
  domain: Type.String(),
  scope: Type.String(),
  context: Nullable(Type.String()),
  before: Type.String(),
  after: Type.String(),
  created_by: Type.String(),
  created_at: Type.Integer(),
  processed_at: Nullable(Type.Integer()),
});
export type EditRow = Static<typeof EditRow>;
export type EditInsert = InsertOf<EditRow, "id" | "domain" | "before" | "after" | "created_by" | "created_at">;
export type EditPatch = Partial<Omit<EditRow, "id">>;

export const table = defineTable({ name: "edits", row: EditRow, key: ["id"] });

export const get = (db: Db, id: string): EditRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: EditInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: EditPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
