// The `secrets` table. What Radar knows about each secret: never the value (src/secrets/vault.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const SecretRow = Type.Object({
  name: Type.String(),
  source: Type.String(),
  ref: Nullable(Type.String()),
  tail: Type.String(),
  set_at: Type.Integer(),
  set_by: Type.String(),
  last_used_at: Nullable(Type.Integer()),
});
export type SecretRow = Static<typeof SecretRow>;
export type SecretInsert = InsertOf<SecretRow, "name" | "source" | "set_at" | "set_by">;
export type SecretPatch = Partial<Omit<SecretRow, "name">>;

export const table = defineTable({ name: "secrets", row: SecretRow, key: ["name"] });

export const get = (db: Db, name: string): SecretRow | undefined => table.get(db, { name });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: SecretInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, name: string, p: SecretPatch): number => table.patch(db, { name }, p);
export const remove = (db: Db, name: string): number => table.remove(db, { name });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Records a secret (where it lives, never its value): made, or replaced keeping when it was last used. */
export function upsert(db: Db, name: string, source: string, ref: string | null, tail: string, setAt: number, setBy: string): void {
  stmt(
    db,
    "INSERT INTO secrets (name, source, ref, tail, set_at, set_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET source = excluded.source, ref = excluded.ref, tail = excluded.tail, set_at = excluded.set_at, set_by = excluded.set_by",
  ).run(name, source, ref, tail, setAt, setBy);
}
