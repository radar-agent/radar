// The `search` table. The full-text index (FTS5) over notes, tickets and sources (src/memory/search.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const SearchDocRow = Type.Object({
  kind: Nullable(Type.String()),
  ref: Nullable(Type.String()),
  title: Nullable(Type.String()),
  body: Nullable(Type.String()),
});
export type SearchDocRow = Static<typeof SearchDocRow>;
export type SearchDocInsert = InsertOf<SearchDocRow, never>;
export type SearchDocPatch = Partial<SearchDocRow>;

export const table = defineTable({ name: "search", row: SearchDocRow, key: [] });

export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: SearchDocInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
