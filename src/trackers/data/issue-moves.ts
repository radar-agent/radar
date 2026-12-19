// The `issue_moves` table (src/trackers/data/migrations/): changes Radar still has to make in a tracker (an issue to In
// Review or Done, a parent to close once its children are done, a relation to mirror, an issue Radar filed marked a
// duplicate of the one that replaced it), tried until they go through.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";

export type Action = "review" | "done" | "settle" | "blocks" | "parent" | "duplicate";

export const IssueMoveRow = Type.Object({
  id: Type.Integer(),
  tracker: Type.String(),
  key: Type.String(),
  action: Type.Union([
    Type.Literal("review"),
    Type.Literal("done"),
    Type.Literal("settle"),
    Type.Literal("blocks"),
    Type.Literal("parent"),
    Type.Literal("duplicate"),
  ]),
  other: Nullable(Type.String()),
  why: Type.String(),
  tries: Type.Integer(),
  next_at: Type.Integer(),
  last_error: Nullable(Type.String()),
  ended: Nullable(Type.Union([Type.Literal("done"), Type.Literal("dropped"), Type.Literal("failed")])),
  created_at: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
});
export type IssueMoveRow = Static<typeof IssueMoveRow>;
export type IssueMoveInsert = InsertOf<IssueMoveRow, "tracker" | "key" | "action" | "why" | "next_at" | "created_at">;

export const table = defineTable({ name: "issue_moves", row: IssueMoveRow, key: ["id"] });

export const insert = (db: Db, row: IssueMoveInsert) => table.insert(db, row);
export const patch = (db: Db, id: number, p: Partial<Omit<IssueMoveRow, "id">>) => table.patch(db, { id }, p);
export const list = table.list;

/** Moves still to make, due by `now`, oldest first. */
export const due = (db: Db, now: number, limit = 50): IssueMoveRow[] =>
  (
    stmt(db, "SELECT * FROM issue_moves WHERE ended IS NULL AND next_at <= ? ORDER BY id LIMIT ?").all(now, limit) as Record<
      string,
      never
    >[]
  ).map((r) => table.decode(r) as IssueMoveRow);

/** Whether the same change is already waiting (so a repeat isn't queued twice). */
export const waiting = (db: Db, m: Pick<IssueMoveRow, "tracker" | "key" | "action" | "other">): boolean =>
  stmt(
    db,
    "SELECT 1 FROM issue_moves WHERE ended IS NULL AND tracker = ? AND key = ? AND action = ? AND COALESCE(other, '') = ? LIMIT 1",
  ).get(m.tracker, m.key, m.action, m.other ?? "") !== undefined;
