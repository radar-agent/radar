// The `fit_profiles` table (src/fit/data/migrations/): every time a ticket was scored. A ticket's profile is its newest
// row; the older ones are its history.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../../data/db.ts";
import { defineTable, type InsertOf, Nullable } from "../../data/table.ts";

export const ProfileRow = Type.Object({
  id: Type.Integer(),
  ticket: Type.String(),
  kind: Type.String(),
  facets: Type.Record(Type.String(), Type.Integer()),
  minutes: Nullable(Type.Number()),
  size: Nullable(Type.Integer()),
  difficulty: Type.Integer(),
  scorer: Type.String(),
  source: Type.String(),
  by: Type.String(),
  why: Nullable(Type.String()),
  at: Type.Integer(),
});
export type ProfileRow = Static<typeof ProfileRow>;
export type ProfileInsert = InsertOf<ProfileRow, "ticket" | "kind" | "difficulty" | "scorer" | "source" | "by" | "at">;

export const table = defineTable({ name: "fit_profiles", row: ProfileRow, key: ["id"], json: ["facets"], prose: ["why"] });

export const insert = (db: Db, row: ProfileInsert): number => Number(table.insert(db, row).lastInsertRowid);
/** A ticket's profile now: its newest scoring. */
export const latest = (db: Db, ticket: string): ProfileRow | undefined =>
  table.list(db, { ticket }, { order: [["id", "desc"]], limit: 1 })[0];
/** Every scoring of a ticket, oldest first. */
export const history = (db: Db, ticket: string): ProfileRow[] => table.list(db, { ticket }, { order: [["id", "asc"]] });
/** Whether a ticket was scored from this source (a plan, `plan:<ticket>`). */
export const scoredFrom = (db: Db, ticket: string, source: string): boolean => table.exists(db, { ticket, source });

/** Each of these tickets' profile now, by ticket. */
export function latestOf(db: Db, tickets: string[]): Map<string, ProfileRow> {
  if (!tickets.length) return new Map();
  const rows = stmt(
    db,
    `SELECT p.* FROM fit_profiles p
      WHERE p.ticket IN (SELECT value FROM json_each(?))
        AND p.id = (SELECT MAX(q.id) FROM fit_profiles q WHERE q.ticket = p.ticket)`,
  ).all(JSON.stringify(tickets)) as Record<string, never>[];
  return new Map(rows.map((r) => table.decode(r) as ProfileRow).map((r) => [r.ticket, r]));
}
