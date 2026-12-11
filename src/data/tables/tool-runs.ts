// The `tool_runs` table. Usage ledger: one row per tool call (src/usage/ledger.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const ToolRunRow = Type.Object({
  id: Type.Integer(),
  at: Type.Integer(),
  ticket: Nullable(Type.String()),
  epoch: Nullable(Type.Integer()),
  session: Nullable(Type.String()),
  request_seq: Nullable(Type.Integer()),
  parent_tool: Nullable(Type.String()),
  tool: Type.String(),
  program: Nullable(Type.String()),
  ms: Nullable(Type.Integer()),
  ok: Nullable(Type.Integer()),
  arg_tokens: Type.Integer(),
  result_tokens: Type.Integer(),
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
  skill: Nullable(Type.String()),
  harness: Type.String(),
});
export type ToolRunRow = Static<typeof ToolRunRow>;
export type ToolRunInsert = InsertOf<ToolRunRow, "at" | "tool" | "harness">;
export type ToolRunPatch = Partial<Omit<ToolRunRow, "id">>;

export const table = defineTable({ name: "tool_runs", row: ToolRunRow, key: ["id"] });

export const get = (db: Db, id: number): ToolRunRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: ToolRunInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: number, p: ToolRunPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: number): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
