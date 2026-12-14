// The `journal` table. Decisions, rulings and experiments (src/memory/journal.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const JournalEntryRow = Type.Object({
  id: Type.String(),
  type: Type.Union([Type.Literal("decision"), Type.Literal("ruling"), Type.Literal("experiment")]),
  title: Type.String(),
  status: Type.String(),
  context: Type.String(),
  options: Type.Array(Type.String()),
  choice: Type.String(),
  why: Type.String(),
  check_: Type.String(),
  decided_by: Nullable(Type.String()),
  body: Type.String(),
  date: Type.Integer(),
  created_by: Type.String(),
  created_at: Type.Integer(),
  updated_at: Type.Integer(),
});
export type JournalEntryRow = Static<typeof JournalEntryRow>;
export type JournalEntryInsert = InsertOf<JournalEntryRow, "id" | "type" | "title" | "date" | "created_by" | "created_at" | "updated_at">;
export type JournalEntryPatch = Partial<Omit<JournalEntryRow, "id">>;

export const table = defineTable({
  name: "journal",
  row: JournalEntryRow,
  key: ["id"],
  json: ["options"],
  prose: ["context", "choice", "why", "body"],
});

export const get = (db: Db, id: string): JournalEntryRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: JournalEntryInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: JournalEntryPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
