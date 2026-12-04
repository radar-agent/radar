// The `join_codes` table. One-time codes a worker machine joins with, stored hashed (src/machines/trust.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const JoinCodeRow = Type.Object({
  hash: Type.String(),
  machine: Type.String(),
  expires_at: Type.Integer(),
  used_at: Nullable(Type.Integer()),
});
export type JoinCodeRow = Static<typeof JoinCodeRow>;
export type JoinCodeInsert = InsertOf<JoinCodeRow, "hash" | "machine" | "expires_at">;
export type JoinCodePatch = Partial<Omit<JoinCodeRow, "hash">>;

export const table = defineTable({ name: "join_codes", row: JoinCodeRow, key: ["hash"] });

export const get = (db: Db, hash: string): JoinCodeRow | undefined => table.get(db, { hash });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: JoinCodeInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, hash: string, p: JoinCodePatch): number => table.patch(db, { hash }, p);
export const remove = (db: Db, hash: string): number => table.remove(db, { hash });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
