// The `voice_examples` table. Examples of a voice's writing.
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const VoiceExampleRow = Type.Object({
  id: Type.String(),
  voice: Type.String(),
  text: Type.String(),
  source: Nullable(Type.String()),
  created_at: Type.Integer(),
});
export type VoiceExampleRow = Static<typeof VoiceExampleRow>;
export type VoiceExampleInsert = InsertOf<VoiceExampleRow, "id" | "voice" | "text" | "created_at">;
export type VoiceExamplePatch = Partial<Omit<VoiceExampleRow, "id">>;

export const table = defineTable({ name: "voice_examples", row: VoiceExampleRow, key: ["id"] });

export const get = (db: Db, id: string): VoiceExampleRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: VoiceExampleInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: VoiceExamplePatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
