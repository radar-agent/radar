// The `wf_inbox` table: typed events, each kept once by its source and id until it expires.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";
import * as events from "../../data/tables/events.ts";

export const InboxRow = Type.Object({
  seq: Type.Integer(),
  source: Type.String(),
  id: Type.String(),
  type: Type.String(),
  subject: Type.String(),
  ticket: Nullable(Type.String()),
  time: Type.Integer(),
  data: Type.Record(Type.String(), Type.Unknown()),
  expires_at: Type.Integer(),
});
export type InboxRow = Static<typeof InboxRow>;

export const table = defineTable({ name: "wf_inbox", row: InboxRow, key: ["seq"], json: ["data"] });

/** Keeps an event unless one with its source and id is already in; true when it's new. */
export const insert = (db: Db, row: InsertOf<InboxRow, "source" | "id" | "type" | "time" | "expires_at">): boolean =>
  table.insert(db, row, { or: "ignore" }).changes > 0;

/** Events of a type after `seq`, oldest first. */
export const after = (db: Db, type: string, seq: number, limit = 200): InboxRow[] =>
  (stmt(db, "SELECT * FROM wf_inbox WHERE type = ? AND seq > ? ORDER BY seq LIMIT ?").all(type, seq, limit) as Record<string, never>[]).map(
    (r) => table.decode(r) as InboxRow,
  );

/** The first `seq` before every event of a type that arrived at or after `time`: where reading from that time starts. */
export const seqBefore = (db: Db, type: string, time: number): number =>
  (
    stmt(
      db,
      "SELECT COALESCE(MIN(seq), (SELECT COALESCE(MAX(seq), 0) + 1 FROM wf_inbox)) - 1 AS s FROM wf_inbox WHERE type = ? AND time >= ?",
    ).get(type, time) as { s: number }
  ).s;

export const lastSeq = (db: Db): number => (stmt(db, "SELECT COALESCE(MAX(seq), 0) AS s FROM wf_inbox").get() as { s: number }).s;

/** The newest events, of one type or all, newest first. */
export const recent = (db: Db, type: string | null, limit = 20): InboxRow[] =>
  table.list(db, type ? { type } : {}, { order: [["seq", "desc"]], limit });

export const expire = (db: Db, now: number): number => Number(stmt(db, "DELETE FROM wf_inbox WHERE expires_at < ?").run(now).changes);

/** Log events of the given kinds after `seq`, oldest first. */
export function logAfter(db: Db, kinds: string[], seq: number, limit = 500): events.EventRow[] {
  if (!kinds.length) return [];
  return (
    stmt(db, `SELECT * FROM events WHERE seq > ? AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY seq LIMIT ?`).all(
      seq,
      ...kinds,
      limit,
    ) as Record<string, never>[]
  ).map((r) => events.table.decode(r) as events.EventRow);
}

/** The newest log event's seq. */
export const logLast = (db: Db): number => (stmt(db, "SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;
