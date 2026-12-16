// The `round_guidance` table. What the lead or the person wrote for a PR's rounds (src/prs/guidance.ts), kept apart
// from Radar's reads until a model's round uses it or an edit of the brief takes it out.
// Row contract and CRUD (src/data/table.ts).

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const RoundGuidanceRow = Type.Object({
  id: Type.Integer(),
  pr: Type.String(),
  text: Type.String(),
  by: Type.String(),
  at: Type.Integer(),
  /** 1: it sets the round's scope (Radar's read is then for reference); 0: a note of Radar's own. */
  scope: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
  /** used (a model's round had it) or withdrawn (an edit of the brief took it out). */
  ended_how: Nullable(Type.String()),
  /** The run that used it (`<ticket>#<epoch>`), or who withdrew it. */
  ended_by: Nullable(Type.String()),
});
export type RoundGuidanceRow = Static<typeof RoundGuidanceRow>;
export type RoundGuidanceInsert = InsertOf<RoundGuidanceRow, "pr" | "text" | "by" | "at">;
export type RoundGuidancePatch = Partial<Omit<RoundGuidanceRow, "id">>;

export const table = defineTable({ name: "round_guidance", row: RoundGuidanceRow, key: ["id"], prose: ["text"] });

export const get = (db: Db, id: number): RoundGuidanceRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: RoundGuidanceInsert): number => Number(table.insert(db, row).lastInsertRowid);
export const patch = (db: Db, id: number, p: RoundGuidancePatch): number => table.patch(db, { id }, p);
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
