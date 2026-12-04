// The `api_requests` table. Answers to idempotent worker API requests, by key (src/node/hub.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf } from "../table.ts";

export const ApiRequestRow = Type.Object({
  key: Type.String(),
  response: Type.Unknown(),
  at: Type.Integer(),
});
export type ApiRequestRow = Static<typeof ApiRequestRow>;
export type ApiRequestInsert = InsertOf<ApiRequestRow, "key" | "response" | "at">;
export type ApiRequestPatch = Partial<Omit<ApiRequestRow, "key">>;

export const table = defineTable({ name: "api_requests", row: ApiRequestRow, key: ["key"], json: ["response"] });

export const get = (db: Db, key: string): ApiRequestRow | undefined => table.get(db, { key });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: ApiRequestInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, key: string, p: ApiRequestPatch): number => table.patch(db, { key }, p);
export const remove = (db: Db, key: string): number => table.remove(db, { key });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Keeps the answer to an idempotent request (its JSON text), unless one is kept for the key already. */
export function remember(db: Db, key: string, response: string, at: number): void {
  stmt(db, "INSERT OR IGNORE INTO api_requests (key, response, at) VALUES (?, ?, ?)").run(key, response, at);
}
