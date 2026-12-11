// The `run_context` table. Usage ledger: each run's starting context by section (src/usage/ledger.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const RunContextRow = Type.Object({
  id: Type.Integer(),
  at: Type.Integer(),
  ticket: Nullable(Type.String()),
  epoch: Nullable(Type.Integer()),
  section: Type.String(),
  tokens: Type.Integer(),
  items: Nullable(Type.Integer()),
  epic: Nullable(Type.String()),
  stream: Nullable(Type.String()),
  repo: Nullable(Type.String()),
  role: Nullable(Type.String()),
  config: Nullable(Type.String()),
  connection: Nullable(Type.String()),
  model: Nullable(Type.String()),
  effort: Nullable(Type.String()),
  machine: Nullable(Type.String()),
  pr: Nullable(Type.String()),
  kind: Nullable(Type.String()),
  stage: Nullable(Type.String()),
  workflow: Nullable(Type.String()),
  session: Nullable(Type.String()),
  harness: Nullable(Type.String()),
});
export type RunContextRow = Static<typeof RunContextRow>;
export type RunContextInsert = InsertOf<RunContextRow, "at" | "section" | "tokens">;
export type RunContextPatch = Partial<Omit<RunContextRow, "id">>;

export const table = defineTable({ name: "run_context", row: RunContextRow, key: ["id"] });

export const get = (db: Db, id: number): RunContextRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: RunContextInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: number, p: RunContextPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: number): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
