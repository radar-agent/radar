// The `job_runs` table. When each scheduled job last ran and how it went.
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const JobRunRow = Type.Object({
  job: Type.String(),
  at: Type.Integer(),
  status: Type.String(),
  note: Nullable(Type.String()),
});
export type JobRunRow = Static<typeof JobRunRow>;
export type JobRunInsert = InsertOf<JobRunRow, "job" | "at" | "status">;
export type JobRunPatch = Partial<JobRunRow>;

export const table = defineTable({ name: "job_runs", row: JobRunRow, key: [] });

export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: JobRunInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** When the job last ran (any status), or null. */
export function lastAt(db: Db, job: string): number | null {
  return (stmt(db, "SELECT MAX(at) AS at FROM job_runs WHERE job = ?").get(job) as { at: number | null }).at;
}
