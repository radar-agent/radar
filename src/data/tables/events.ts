// The `events` table. The append-only event log. Written only by event() in src/data/db.ts; a trigger refuses updates and deletes.
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const EventRow = Type.Object({
  seq: Type.Integer(),
  ticket: Nullable(Type.String()),
  actor: Type.String(),
  kind: Type.String(),
  payload: Type.Record(Type.String(), Type.Unknown()),
  at: Type.Integer(),
});
export type EventRow = Static<typeof EventRow>;
export type EventInsert = InsertOf<EventRow, "actor" | "kind" | "at">;
export type EventPatch = Partial<Omit<EventRow, "seq">>;

export const table = defineTable({ name: "events", row: EventRow, key: ["seq"], json: ["payload"] });

export const get = (db: Db, seq: number): EventRow | undefined => table.get(db, { seq });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: EventInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, seq: number, p: EventPatch): number => table.patch(db, { seq }, p);
export const remove = (db: Db, seq: number): number => table.remove(db, { seq });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
