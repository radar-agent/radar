// The `sources` table. Raw material Radar ingested: meetings, documents, chats (src/memory/sources.ts, src/ingest/).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const SourceRow = Type.Object({
  id: Type.String(),
  kind: Type.String(),
  title: Type.String(),
  path: Nullable(Type.String()),
  url: Nullable(Type.String()),
  meta: Type.Record(Type.String(), Type.Unknown()),
  created_by: Type.String(),
  created_at: Type.Integer(),
  hash: Nullable(Type.String()),
  extracted_at: Nullable(Type.Integer()),
  extract_error: Nullable(Type.String()),
});
export type SourceRow = Static<typeof SourceRow>;
export type SourceInsert = InsertOf<SourceRow, "id" | "kind" | "title" | "created_by" | "created_at">;
export type SourcePatch = Partial<Omit<SourceRow, "id">>;

export const table = defineTable({ name: "sources", row: SourceRow, key: ["id"], json: ["meta"] });

export const get = (db: Db, id: string): SourceRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: SourceInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: SourcePatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
