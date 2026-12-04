// The `relations` table. Edges between tickets: blocks, parent_of, related, discovered_from, duplicates, supersedes.
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf } from "../table.ts";

export const RelationRow = Type.Object({
  src: Type.String(),
  dst: Type.String(),
  kind: Type.String(),
  created_by: Type.String(),
  created_at: Type.Integer(),
});
export type RelationRow = Static<typeof RelationRow>;
export type RelationInsert = InsertOf<RelationRow, "src" | "dst" | "kind" | "created_by" | "created_at">;
export type RelationPatch = Partial<Omit<RelationRow, "src" | "dst" | "kind">>;

export const table = defineTable({ name: "relations", row: RelationRow, key: ["src", "dst", "kind"] });

export const get = (db: Db, key: Pick<RelationRow, "src" | "dst" | "kind">): RelationRow | undefined => table.get(db, key);
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: RelationInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: Pick<RelationRow, "src" | "dst" | "kind">, p: RelationPatch): number => table.patch(db, key, p);
export const remove = (db: Db, key: Pick<RelationRow, "src" | "dst" | "kind">): number => table.remove(db, key);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Deletes every edge into or out of `id`. */
export function removeAllOf(db: Db, id: string): number {
  return Number(stmt(db, "DELETE FROM relations WHERE src = ? OR dst = ?").run(id, id).changes);
}

/** Whether `from` reaches `to` along `kind` edges (recursive CTE). */
export function reaches(db: Db, from: string, kind: string, to: string): boolean {
  const r = stmt(
    db,
    `WITH RECURSIVE walk(id) AS (
         SELECT ? UNION SELECT r.dst FROM relations r JOIN walk w ON r.src = w.id WHERE r.kind = ?)
       SELECT 1 FROM walk WHERE id = ? LIMIT 1`,
  ).get(from, kind, to);
  return Boolean(r);
}

/** Every edge into or out of `id`, by kind. */
export function edgesOf(db: Db, id: string): Pick<RelationRow, "src" | "dst" | "kind">[] {
  return stmt(db, "SELECT src, dst, kind FROM relations WHERE src = ? OR dst = ? ORDER BY kind").all(id, id) as Pick<
    RelationRow,
    "src" | "dst" | "kind"
  >[];
}
