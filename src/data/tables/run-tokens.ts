// The `run_tokens` table. Each remote run's own token, stored hashed (src/machines/trust.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf } from "../table.ts";

export const RunTokenRow = Type.Object({
  hash: Type.String(),
  ticket: Type.String(),
  epoch: Type.Integer(),
  machine: Type.String(),
  created_at: Type.Integer(),
});
export type RunTokenRow = Static<typeof RunTokenRow>;
export type RunTokenInsert = InsertOf<RunTokenRow, "hash" | "ticket" | "epoch" | "machine" | "created_at">;
export type RunTokenPatch = Partial<Omit<RunTokenRow, "hash">>;

export const table = defineTable({ name: "run_tokens", row: RunTokenRow, key: ["hash"] });

export const get = (db: Db, hash: string): RunTokenRow | undefined => table.get(db, { hash });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: RunTokenInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, hash: string, p: RunTokenPatch): number => table.patch(db, { hash }, p);
export const remove = (db: Db, hash: string): number => table.remove(db, { hash });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** The run a token (by its hash) belongs to. */
export function runOf(db: Db, hash: string): { ticket: string; epoch: number; machine: string } | undefined {
  return stmt(db, "SELECT ticket, epoch, machine FROM run_tokens WHERE hash = ?").get(hash) as
    | { ticket: string; epoch: number; machine: string }
    | undefined;
}
