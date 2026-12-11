// The `improvements` table (src/evals/data/schema.ts): a change to a role's configuration that Radar proposed or
// applied, with the report the person reads, until it's replaced, reverted or rejected.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";
import { nextId } from "./ids.ts";

export const ImprovementStatus = Type.Union([
  Type.Literal("proposed"),
  Type.Literal("applied"),
  Type.Literal("replaced"),
  Type.Literal("reverted"),
  Type.Literal("rejected"),
]);
export type ImprovementStatus = Static<typeof ImprovementStatus>;

export const ImprovementRow = Type.Object({
  id: Type.String(),
  experiment: Nullable(Type.String()),
  role: Type.String(),
  task_type: Type.String(),
  before: Type.String(),
  after: Type.String(),
  status: ImprovementStatus,
  report: Type.String(),
  at: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
  ended_by: Nullable(Type.String()),
  why: Nullable(Type.String()),
  kind: Type.Union([Type.Literal("route"), Type.Literal("role"), Type.Literal("stage")]),
  change: Nullable(Type.String()),
  undo: Nullable(Type.String()),
});
export type ImprovementRow = Static<typeof ImprovementRow>;
export type ImprovementInsert = InsertOf<ImprovementRow, "id" | "role" | "task_type" | "before" | "after" | "status" | "report" | "at">;

export const table = defineTable({ name: "improvements", row: ImprovementRow, key: ["id"] });

export const get = (db: Db, id: string): ImprovementRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const insert = (db: Db, row: ImprovementInsert) => table.insert(db, row);
export const patch = (db: Db, id: string, p: Partial<Omit<ImprovementRow, "id">>) => table.patch(db, { id }, p);
/** The next free id: imp-<n>. */
export const newId = (db: Db) => nextId(db, "improvements", "imp");
