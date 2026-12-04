// The `voices` table. Writing voices (src/voices/voices.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf } from "../table.ts";

export const VoiceRow = Type.Object({
  name: Type.String(),
  description: Type.String(),
  card: Type.Record(Type.String(), Type.Unknown()),
  stats: Type.Record(Type.String(), Type.Unknown()),
  created_by: Type.String(),
  created_at: Type.Integer(),
  updated_at: Type.Integer(),
});
export type VoiceRow = Static<typeof VoiceRow>;
export type VoiceInsert = InsertOf<VoiceRow, "name" | "created_by" | "created_at" | "updated_at">;
export type VoicePatch = Partial<Omit<VoiceRow, "name">>;

export const table = defineTable({ name: "voices", row: VoiceRow, key: ["name"], json: ["card", "stats"] });

export const get = (db: Db, name: string): VoiceRow | undefined => table.get(db, { name });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: VoiceInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, name: string, p: VoicePatch): number => table.patch(db, { name }, p);
export const remove = (db: Db, name: string): number => table.remove(db, { name });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
