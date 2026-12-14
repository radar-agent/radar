// The `drafts` table. Drafts Radar wrote in a voice (src/voices/drafts.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const DraftRow = Type.Object({
  id: Type.String(),
  voice: Nullable(Type.String()),
  style: Nullable(Type.String()),
  kind: Type.String(),
  brief: Type.String(),
  path: Type.String(),
  text: Type.String(),
  status: Type.Union([Type.Literal("draft"), Type.Literal("final"), Type.Literal("discarded")]),
  created_by: Type.String(),
  created_at: Type.Integer(),
  finished_at: Nullable(Type.Integer()),
});
export type DraftRow = Static<typeof DraftRow>;
export type DraftInsert = InsertOf<DraftRow, "id" | "kind" | "brief" | "path" | "text" | "created_by" | "created_at">;
export type DraftPatch = Partial<Omit<DraftRow, "id">>;

export const table = defineTable({ name: "drafts", row: DraftRow, key: ["id"], prose: ["brief", "text"] });

export const get = (db: Db, id: string): DraftRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: DraftInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: DraftPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
