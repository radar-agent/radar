// The `trunks` table. Local branches that collect landed work (src/pool/trunk.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const TrunkRow = Type.Object({
  repo: Type.String(),
  name: Type.String(),
  base: Type.String(),
  pr: Nullable(Type.String()),
  created_by: Type.String(),
  created_at: Type.Integer(),
});
export type TrunkRow = Static<typeof TrunkRow>;
export type TrunkInsert = InsertOf<TrunkRow, "repo" | "name" | "base" | "created_by" | "created_at">;
export type TrunkPatch = Partial<Omit<TrunkRow, "repo" | "name">>;

export const table = defineTable({ name: "trunks", row: TrunkRow, key: ["repo", "name"] });

export const get = (db: Db, key: Pick<TrunkRow, "repo" | "name">): TrunkRow | undefined => table.get(db, key);
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: TrunkInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: Pick<TrunkRow, "repo" | "name">, p: TrunkPatch): number => table.patch(db, key, p);
export const remove = (db: Db, key: Pick<TrunkRow, "repo" | "name">): number => table.remove(db, key);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Records a trunk's PR, making the trunk's row if it has none (an existing row keeps its base and creator). */
export function upsertPr(db: Db, r: Pick<TrunkRow, "repo" | "name" | "base" | "pr" | "created_by" | "created_at">): void {
  stmt(
    db,
    "INSERT INTO trunks (repo, name, base, pr, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(repo, name) DO UPDATE SET pr = excluded.pr",
  ).run(r.repo, r.name, r.base, r.pr, r.created_by, r.created_at);
}
