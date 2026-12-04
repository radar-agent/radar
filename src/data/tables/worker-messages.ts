// The `worker_messages` table. Messages for a running worker, delivered between its steps (src/conductor/tell.ts).
// Row contract and CRUD (src/data/table.ts); single-table operations with their own SQL go below them.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { defineTable, type InsertOf, Nullable } from "../table.ts";

export const WorkerMessageRow = Type.Object({
  id: Type.Integer(),
  ticket: Type.String(),
  epoch: Type.Integer(),
  text: Type.String(),
  sender: Type.String(),
  at: Type.Integer(),
  delivered_at: Nullable(Type.Integer()),
});
export type WorkerMessageRow = Static<typeof WorkerMessageRow>;
export type WorkerMessageInsert = InsertOf<WorkerMessageRow, "ticket" | "epoch" | "text" | "sender" | "at">;
export type WorkerMessagePatch = Partial<Omit<WorkerMessageRow, "id">>;

export const table = defineTable({ name: "worker_messages", row: WorkerMessageRow, key: ["id"] });

export const get = (db: Db, id: number): WorkerMessageRow | undefined => table.get(db, { id });
export const find = table.find;
export const list = table.list;
export const count = table.count;
export const exists = table.exists;
export const insert = (db: Db, row: WorkerMessageInsert, o?: { or?: "ignore" | "replace" }) => table.insert(db, row, o);
export const patch = (db: Db, id: number, p: WorkerMessagePatch): number => table.patch(db, { id }, p);
export const remove = (db: Db, id: number): number => table.remove(db, { id });
export const patchWhere = table.patchWhere;
export const removeWhere = table.removeWhere;

/** A message as its readers see it: the sender as `from`. */
export type WorkerMessageView = Omit<WorkerMessageRow, "sender"> & { from: string };

/** Adds a message for a run; its id. */
export function add(db: Db, ticket: string, epoch: number, text: string, sender: string, at: number): number {
  return (
    stmt(db, "INSERT INTO worker_messages (ticket, epoch, text, sender, at) VALUES (?, ?, ?, ?, ?) RETURNING id").get(
      ticket,
      epoch,
      text,
      sender,
      at,
    ) as { id: number }
  ).id;
}

/** The ticket's undelivered messages, oldest first. */
export function undelivered(db: Db, ticket: string): WorkerMessageView[] {
  return stmt(
    db,
    "SELECT id, ticket, epoch, text, sender AS 'from', at, delivered_at FROM worker_messages WHERE ticket = ? AND delivered_at IS NULL ORDER BY id",
  ).all(ticket) as WorkerMessageView[];
}

/** The ticket's last ten messages, newest first. */
export function recent(db: Db, ticket: string): WorkerMessageView[] {
  return stmt(
    db,
    "SELECT id, ticket, epoch, text, sender AS 'from', at, delivered_at FROM worker_messages WHERE ticket = ? ORDER BY id DESC LIMIT 10",
  ).all(ticket) as WorkerMessageView[];
}
