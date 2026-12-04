// The `cursors` table. Named read positions (the lead's place in the event log, the schema hash).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf } from "../table.ts";

export const CursorRow = Type.Object({
  name: Type.String(),
  seq: Type.Integer(),
});
export type CursorRow = Static<typeof CursorRow>;
export type CursorInsert = InsertOf<CursorRow, "name" | "seq">;
export type CursorPatch = Partial<Omit<CursorRow, "name">>;

export const table = defineTable({ name: "cursors", row: CursorRow, key: ["name"] });

export const get = (db: Db, name: string): CursorRow | undefined => table.get(db, { name });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: CursorInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, name: string, p: CursorPatch): number => table.patch(db, { name }, p);
export const remove = (db: Db, name: string): number => table.remove(db, { name });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Sets a cursor to `seq`, creating it if it's new. */
export const set = (db: Db, name: string, seq: number) =>
  stmt(db, "INSERT INTO cursors (name, seq) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET seq = excluded.seq").run(name, seq);

/** Moves a cursor forward to `seq` (never back), creating it if it's new. */
export const advance = (db: Db, name: string, seq: number) =>
  stmt(db, "INSERT INTO cursors (name, seq) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET seq = MAX(seq, excluded.seq)").run(name, seq);

/** Makes a cursor at 0 unless it exists. */
export const ensureZero = (db: Db, name: string) =>
  stmt(db, "INSERT INTO cursors (name, seq) VALUES (?, 0) ON CONFLICT(name) DO NOTHING").run(name);

/** Sets a cursor to `seq` only while it's at most `atMost` (a claim across processes); the rows changed. */
export const setIfAtMost = (db: Db, name: string, seq: number, atMost: number): number =>
  Number(stmt(db, "UPDATE cursors SET seq = ? WHERE name = ? AND seq <= ?").run(seq, name, atMost).changes);
