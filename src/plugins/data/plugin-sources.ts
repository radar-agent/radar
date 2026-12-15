// The `plugin_sources` table (src/plugins/data/schema.ts): where each installed plugin came from, and what it's pinned to.

import { type Static, Type } from "typebox";
import type { Db } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";

export const SourceRow = Type.Object({
  name: Type.String(),
  kind: Type.String(),
  source: Type.String(),
  ref: Nullable(Type.String()),
  subdir: Nullable(Type.String()),
  via: Nullable(Type.String()),
  sha: Nullable(Type.String()),
  version: Nullable(Type.String()),
  added_by: Type.String(),
  added_at: Type.Integer(),
  updated_at: Type.Integer(),
});
export type SourceRow = Static<typeof SourceRow>;
export type SourceInsert = InsertOf<SourceRow, "name" | "kind" | "source" | "added_by" | "added_at" | "updated_at">;

export const table = defineTable({ name: "plugin_sources", row: SourceRow, key: ["name"] });

export const get = (db: Db, name: string): SourceRow | undefined => table.get(db, { name });
export const list = (db: Db): SourceRow[] => table.list(db, {}, { order: [["name", "asc"]] });
export const insert = (db: Db, row: SourceInsert) => table.insert(db, row);
export const patch = (db: Db, name: string, p: Partial<Omit<SourceRow, "name">>) => table.patch(db, { name }, p);
export const remove = (db: Db, name: string) => table.remove(db, { name });
