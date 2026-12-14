// The `notes` table. Memory notes: threads, people, topics, projects (src/memory/notes.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const NoteRow = Type.Object({
  id: Type.String(),
  kind: Type.String(),
  title: Type.String(),
  status: Type.String(),
  body: Type.String(),
  links: Type.Array(Type.String()), // refs (kind:id)
  review_by: Nullable(Type.Integer()),
  created_by: Type.String(),
  created_at: Type.Integer(),
  updated_at: Type.Integer(),
});
export type NoteRow = Static<typeof NoteRow>;
export type NoteInsert = InsertOf<NoteRow, "id" | "kind" | "title" | "created_by" | "created_at" | "updated_at">;
export type NotePatch = Partial<Omit<NoteRow, "id">>;

export const table = defineTable({ name: "notes", row: NoteRow, key: ["id"], json: ["links"], prose: ["body"] });

export const get = (db: Db, id: string): NoteRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: NoteInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: NotePatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
