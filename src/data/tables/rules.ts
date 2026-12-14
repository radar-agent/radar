// The `rules` table. Learned and stated rules (src/memory/rules.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const RuleRow = Type.Object({
  id: Type.String(),
  statement: Type.String(),
  domain: Type.String(),
  scope: Type.String(),
  strength: Type.Union([Type.Literal("must"), Type.Literal("prefer"), Type.Literal("avoid")]),
  kind: Type.Union([Type.Literal("ruling"), Type.Literal("preference"), Type.Literal("habit")]),
  status: Type.Union([Type.Literal("candidate"), Type.Literal("proposed"), Type.Literal("accepted"), Type.Literal("retired")]),
  source: Type.Union([
    Type.Literal("explicit_ruling"),
    Type.Literal("repeated_edit"),
    Type.Literal("single_remark"),
    Type.Literal("inferred"),
    Type.Literal("imported"),
  ]),
  evidence: Type.Array(Type.String()), // refs
  counter_evidence: Type.Array(Type.String()), // refs
  applied_count: Type.Integer(),
  overridden_count: Type.Integer(),
  last_applied: Nullable(Type.Integer()),
  superseded_by: Nullable(Type.String()),
  journal: Nullable(Type.String()),
  created_by: Type.String(),
  created_at: Type.Integer(),
  updated_at: Type.Integer(),
});
export type RuleRow = Static<typeof RuleRow>;
export type RuleInsert = InsertOf<RuleRow, "id" | "statement" | "domain" | "source" | "created_by" | "created_at" | "updated_at">;
export type RulePatch = Partial<Omit<RuleRow, "id">>;

export const table = defineTable({
  name: "rules",
  row: RuleRow,
  key: ["id"],
  json: ["evidence", "counter_evidence"],
  prose: ["statement"],
});

export const get = (db: Db, id: string): RuleRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: RuleInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: RulePatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Counts one more application of rule `id`, at `now`. */
export const markApplied = (db: Db, id: string, now: number): void => {
  stmt(db, "UPDATE rules SET applied_count = applied_count + 1, last_applied = ? WHERE id = ?").run(now, id);
};

/** Retires every rule in `scope` that isn't retired already (a voice deleted: its rules' history stays). */
export const retireScope = (db: Db, scope: string, now: number): void => {
  stmt(db, "UPDATE rules SET status = 'retired', updated_at = ? WHERE scope = ? AND status <> 'retired'").run(now, scope);
};
