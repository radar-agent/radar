// The `experiments` table (src/evals/data/schema.ts): a challenger configuration tested against a role's current one
// on one type of work.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";
import { nextId } from "./ids.ts";

export const ExperimentRow = Type.Object({
  id: Type.String(),
  role: Type.String(),
  task_type: Type.String(),
  incumbent: Type.String(),
  challenger: Type.String(),
  status: Type.Union([Type.Literal("running"), Type.Literal("won"), Type.Literal("lost"), Type.Literal("stopped")]),
  started_at: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
  why: Nullable(Type.String()),
  result: Nullable(Type.String()),
});
export type ExperimentRow = Static<typeof ExperimentRow>;
export type ExperimentInsert = InsertOf<ExperimentRow, "id" | "role" | "task_type" | "incumbent" | "challenger" | "status" | "started_at">;

export const table = defineTable({ name: "experiments", row: ExperimentRow, key: ["id"] });

export const get = (db: Db, id: string): ExperimentRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const insert = (db: Db, row: ExperimentInsert) => table.insert(db, row);
export const patch = (db: Db, id: string, p: Partial<Omit<ExperimentRow, "id">>) => table.patch(db, { id }, p);
/** The next free id: exp-<n>. */
export const newId = (db: Db) => nextId(db, "experiments", "exp");
