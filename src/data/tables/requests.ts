// The `requests` table. Usage ledger: one row per model request (src/usage/ledger.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const RequestRow = Type.Object({
  id: Type.Integer(),
  at: Type.Integer(),
  ticket: Nullable(Type.String()),
  epoch: Nullable(Type.Integer()),
  session: Nullable(Type.String()),
  seq: Type.Integer(),
  parent_tool: Nullable(Type.String()),
  ms: Nullable(Type.Integer()),
  ttft_ms: Nullable(Type.Integer()),
  model: Nullable(Type.String()),
  input: Type.Integer(),
  cache_read: Type.Integer(),
  cache_write: Type.Integer(),
  output: Type.Integer(),
  context: Type.Integer(),
  tools: Type.Integer(),
  compacted: Type.Integer(),
  epic: Nullable(Type.String()),
  stream: Nullable(Type.String()),
  repo: Nullable(Type.String()),
  role: Nullable(Type.String()),
  config: Nullable(Type.String()),
  connection: Nullable(Type.String()),
  effort: Nullable(Type.String()),
  machine: Nullable(Type.String()),
  pr: Nullable(Type.String()),
  kind: Nullable(Type.String()),
  stage: Nullable(Type.String()),
  workflow: Nullable(Type.String()),
  c_system: Nullable(Type.Integer()),
  c_schemas: Nullable(Type.Integer()),
  c_injected: Nullable(Type.Integer()),
  c_skills: Nullable(Type.Integer()),
  c_user: Nullable(Type.Integer()),
  c_tools: Nullable(Type.Integer()),
  c_reasoning: Nullable(Type.Integer()),
  c_answers: Nullable(Type.Integer()),
  o_reasoning: Nullable(Type.Integer()),
  o_calls: Nullable(Type.Integer()),
  harness: Type.String(),
  grain: Type.String(),
  usage_id: Nullable(Type.Integer()),
  via: Nullable(Type.String()),
});
export type RequestRow = Static<typeof RequestRow>;
/** The harness is always named: every row comes from one. */
export type RequestInsert = InsertOf<RequestRow, "at" | "seq" | "harness">;
export type RequestPatch = Partial<Omit<RequestRow, "id">>;

export const table = defineTable({ name: "requests", row: RequestRow, key: ["id"] });

export const get = (db: Db, id: number): RequestRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: RequestInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: number, p: RequestPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: number): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** A request row's grain: one model request, one turn of several (a harness that reports per turn), or one run's
 *  summary (a harness with no per-request report: its `usage` row's totals). */
export const GRAINS = ["request", "turn", "summary"] as const;
export type Grain = (typeof GRAINS)[number];

/** The categories a request's window is split into (src/usage/categories.ts), in this order everywhere. */
export const CATEGORIES = ["system", "schemas", "injected", "skills", "user", "tools", "reasoning", "answers"] as const;
export type Category = (typeof CATEGORIES)[number];
/** The request columns that hold them: what the window held, summing to `context`. */
export const CAT_COL: Record<Category, string> = {
  system: "c_system",
  schemas: "c_schemas",
  injected: "c_injected",
  skills: "c_skills",
  user: "c_user",
  tools: "c_tools",
  reasoning: "c_reasoning",
  answers: "c_answers",
};
