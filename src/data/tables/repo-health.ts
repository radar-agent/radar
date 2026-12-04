// The `repo_health` table. Machines that couldn't ready a repo's checkouts, until when (src/machines/health.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf } from "../table.ts";

export const RepoHealthRow = Type.Object({
  machine: Type.String(),
  repo: Type.String(),
  step: Type.String(),
  output: Type.String(),
  failures: Type.Integer(),
  at: Type.Integer(),
  retry_at: Type.Integer(),
});
export type RepoHealthRow = Static<typeof RepoHealthRow>;
export type RepoHealthInsert = InsertOf<RepoHealthRow, "machine" | "repo" | "step" | "output" | "failures" | "at" | "retry_at">;
export type RepoHealthPatch = Partial<Omit<RepoHealthRow, "machine" | "repo">>;

export const table = defineTable({ name: "repo_health", row: RepoHealthRow, key: ["machine", "repo"] });

export const get = (db: Db, key: Pick<RepoHealthRow, "machine" | "repo">): RepoHealthRow | undefined => table.get(db, key);
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: RepoHealthInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: Pick<RepoHealthRow, "machine" | "repo">, p: RepoHealthPatch): number => table.patch(db, key, p);
export const remove = (db: Db, key: Pick<RepoHealthRow, "machine" | "repo">): number => table.remove(db, key);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
