// The `findings` table. Every review finding with its verdict and what the worker did about it (src/review/gate.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const FindingRow = Type.Object({
  id: Type.String(),
  ticket: Type.String(),
  head: Type.String(),
  source: Type.String(),
  path: Type.String(),
  line: Nullable(Type.Integer()),
  kind: Type.String(),
  severity: Type.String(),
  summary: Type.String(),
  scenario: Type.String(),
  verdict: Type.String(),
  reason: Type.String(),
  blocking: Type.Integer(),
  fingerprint: Type.String(),
  round: Nullable(Type.Integer()),
  outcome: Nullable(Type.String()),
  outcome_why: Nullable(Type.String()),
  created_at: Type.Integer(),
  updated_at: Nullable(Type.Integer()),
  class: Nullable(Type.String()),
});
export type FindingRow = Static<typeof FindingRow>;
export type FindingInsert = InsertOf<
  FindingRow,
  "id" | "ticket" | "head" | "source" | "path" | "kind" | "severity" | "summary" | "verdict" | "blocking" | "fingerprint" | "created_at"
>;
export type FindingPatch = Partial<Omit<FindingRow, "id">>;

export const table = defineTable({ name: "findings", row: FindingRow, key: ["id"], prose: ["summary", "scenario", "reason"] });

export const get = (db: Db, id: string): FindingRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: FindingInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: FindingPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
