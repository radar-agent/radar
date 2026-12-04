// The `live_context` table. Each running agent's live context, one row per running ticket (src/usage/live-context.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const LiveContextRow = Type.Object({
  ticket: Type.String(),
  epoch: Type.Integer(),
  at: Type.Integer(),
  context: Type.Integer(),
  requests: Type.Integer(),
  tokens: Type.Integer(),
  model: Nullable(Type.String()),
});
export type LiveContextRow = Static<typeof LiveContextRow>;
export type LiveContextInsert = InsertOf<LiveContextRow, "ticket" | "epoch" | "at">;
export type LiveContextPatch = Partial<Omit<LiveContextRow, "ticket">>;

export const table = defineTable({ name: "live_context", row: LiveContextRow, key: ["ticket"] });

export const get = (db: Db, ticket: string): LiveContextRow | undefined => table.get(db, { ticket });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: LiveContextInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, ticket: string, p: LiveContextPatch): number => table.patch(db, { ticket }, p);
export const remove = (db: Db, ticket: string): number => table.remove(db, { ticket });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** Stores a running ticket's snapshot in place: one row per ticket; a model already known is kept when none is given. */
export function upsert(db: Db, r: Omit<LiveContextRow, "model"> & { model: string | null }): void {
  stmt(
    db,
    `INSERT INTO live_context (ticket, epoch, at, context, requests, tokens, model) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ticket) DO UPDATE SET epoch = excluded.epoch, at = excluded.at, context = excluded.context, requests = excluded.requests,
        tokens = excluded.tokens, model = COALESCE(excluded.model, live_context.model)`,
  ).run(r.ticket, r.epoch, r.at, r.context, r.requests, r.tokens, r.model);
}
