// The `fit_outcomes` table (src/fit/data/migrations/): the graded outcome of each ticket's work, one row per version of
// the label it was graded with.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, Nullable } from "../../data/table.ts";

/** A part of the label: 1 it held, 0 it counts against the work, pending not known yet, null doesn't apply. */
export const PartValue = Type.Union([Type.Literal(1), Type.Literal(0), Type.Literal("pending"), Type.Null()]);
export type PartValue = Static<typeof PartValue>;

export const OutcomeRow = Type.Object({
  ticket: Type.String(),
  label: Type.String(),
  parts: Type.Record(Type.String(), PartValue),
  facts: Type.Record(Type.String(), Type.Unknown()),
  grade: Type.Number(),
  pass: Type.Integer(),
  pending: Type.Integer(),
  route: Nullable(Type.String()),
  runs: Type.Integer(),
  minutes: Nullable(Type.Number()),
  ended_at: Type.Integer(),
  seen_at: Type.Integer(),
  graded_at: Type.Integer(),
});
export type OutcomeRow = Static<typeof OutcomeRow>;

export const table = defineTable({ name: "fit_outcomes", row: OutcomeRow, key: ["ticket", "label"], json: ["parts", "facts"] });

export const get = (db: Db, ticket: string, label: string): OutcomeRow | undefined => table.get(db, { ticket, label });
export const put = (db: Db, row: OutcomeRow) => table.insert(db, row, { or: "replace" });
/** Every outcome graded with this label that ended since `since`, oldest first. */
export const since = (db: Db, label: string, from: number): OutcomeRow[] =>
  (
    stmt(db, "SELECT * FROM fit_outcomes WHERE label = ? AND ended_at >= ? ORDER BY ended_at").all(label, from) as Record<string, never>[]
  ).map((r) => table.decode(r) as OutcomeRow);

/** Whether tickets whose work ended are still to be graded with `label` for the first time. */
export const ungraded = (db: Db, label: string): boolean => {
  const [id] = toGrade(db, label, 1);
  return id !== undefined && !get(db, id, label);
};

/** Tickets to grade with `label`: ended (done or cancelled) after a worker claimed them, and not graded with it since they
 *  last changed, or graded with a part still pending; at most `limit`, those never graded first, then oldest first. */
export function toGrade(db: Db, label: string, limit: number): string[] {
  return (
    stmt(
      db,
      `SELECT t.id FROM tickets t LEFT JOIN fit_outcomes o ON o.ticket = t.id AND o.label = ?
        WHERE t.status IN ('done', 'cancelled')
          AND EXISTS (SELECT 1 FROM events e WHERE e.ticket = t.id AND e.kind = 'claimed')
          AND (o.ticket IS NULL OR o.pending = 1 OR o.seen_at < t.updated_at)
        ORDER BY o.ticket IS NULL DESC, t.updated_at LIMIT ?`,
    ).all(label, limit) as { id: string }[]
  ).map((r) => r.id);
}
