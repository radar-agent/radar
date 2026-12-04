// The `usage` table. One row per agent run's token use and cost (src/usage/).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const UsageRow = Type.Object({
  id: Type.Integer(),
  at: Type.Integer(),
  harness: Type.String(),
  role: Type.String(),
  ticket: Nullable(Type.String()),
  model: Nullable(Type.String()),
  input: Type.Integer(),
  output: Type.Integer(),
  cache_read: Type.Integer(),
  cache_write: Type.Integer(),
  cost_usd: Type.Number(),
  context_tokens: Nullable(Type.Integer()),
  ms: Nullable(Type.Integer()),
  config: Nullable(Type.String()),
  connection: Nullable(Type.String()),
  effort: Nullable(Type.String()),
  session: Nullable(Type.String()),
});
export type UsageRow = Static<typeof UsageRow>;
export type UsageInsert = InsertOf<UsageRow, "at" | "harness" | "role">;
export type UsagePatch = Partial<Omit<UsageRow, "id">>;

export const table = defineTable({ name: "usage", row: UsageRow, key: ["id"] });

export const get = (db: Db, id: number): UsageRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: UsageInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: number, p: UsagePatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: number): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
