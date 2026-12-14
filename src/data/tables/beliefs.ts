// The `beliefs` table. Bitemporal claims on a note, each with its evidence (src/memory/notes.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const BeliefRow = Type.Object({
  id: Type.String(),
  note: Type.String(),
  claim: Type.String(),
  basis: Type.Union([Type.Literal("observed"), Type.Literal("reported"), Type.Literal("inferred"), Type.Literal("confirmed")]),
  evidence: Type.Array(Type.String()), // refs, at least one
  rests_on: Type.Array(Type.String()), // refs to the beliefs it depends on
  valid_from: Type.Integer(),
  valid_until: Nullable(Type.Integer()),
  recorded_at: Type.Integer(),
  superseded_by: Nullable(Type.String()),
  created_by: Type.String(),
});
export type BeliefRow = Static<typeof BeliefRow>;
export type BeliefInsert = InsertOf<
  BeliefRow,
  "id" | "note" | "claim" | "basis" | "evidence" | "valid_from" | "recorded_at" | "created_by"
>;
export type BeliefPatch = Partial<Omit<BeliefRow, "id">>;

export const table = defineTable({ name: "beliefs", row: BeliefRow, key: ["id"], json: ["evidence", "rests_on"], prose: ["claim"] });

export const get = (db: Db, id: string): BeliefRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: BeliefInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: BeliefPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Every belief on notes other than `note` (deleteNote checks none rests on the note's own). */
export const listOutsideNote = (db: Db, note: string): BeliefRow[] =>
  (stmt(db, "SELECT * FROM beliefs WHERE note <> ?").all(note) as Record<string, unknown>[]).map(table.decode);

/** Ids of current beliefs whose evidence matches a LIKE pattern (`%source:<id>%`). */
export const currentCiting = (db: Db, like: string): { id: string }[] =>
  stmt(db, "SELECT id FROM beliefs WHERE valid_until IS NULL AND evidence LIKE ?").all(like) as { id: string }[];

/** Marks `id` superseded by `by`, ending its validity at `from` unless it had already ended. */
export const supersede = (db: Db, id: string, by: string, from: number): void => {
  stmt(db, "UPDATE beliefs SET superseded_by = ?, valid_until = COALESCE(valid_until, ?) WHERE id = ?").run(by, from, id);
};
