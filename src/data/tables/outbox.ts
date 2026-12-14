// The `outbox` table. What a service would send that waits for the person's approval (src/services/outbox.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import type { Db } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const OutboxRow = Type.Object({
  id: Type.String(),
  service: Type.String(),
  action: Type.String(),
  target: Type.String(),
  context: Nullable(Type.String()),
  text: Type.String(),
  original: Type.String(),
  payload: Type.String(),
  link: Nullable(Type.String()),
  why: Nullable(Type.String()),
  status: Type.Union([
    Type.Literal("waiting"),
    Type.Literal("approved"),
    Type.Literal("sent"),
    Type.Literal("failed"),
    Type.Literal("returned"),
    Type.Literal("dropped"),
  ]),
  asked_by: Type.String(),
  ticket: Nullable(Type.String()),
  created_at: Type.Integer(),
  decided_by: Nullable(Type.String()),
  decided_at: Nullable(Type.Integer()),
  note: Nullable(Type.String()),
  result: Nullable(Type.String()),
});
export type OutboxRow = Static<typeof OutboxRow>;
export type OutboxInsert = InsertOf<
  OutboxRow,
  "id" | "service" | "action" | "target" | "text" | "original" | "payload" | "status" | "asked_by" | "created_at"
>;
export type OutboxPatch = Partial<Omit<OutboxRow, "id">>;

export const table = defineTable({ name: "outbox", row: OutboxRow, key: ["id"], prose: ["text", "original"] });

export const get = (db: Db, id: string): OutboxRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: OutboxInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: string, p: OutboxPatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: string): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;
