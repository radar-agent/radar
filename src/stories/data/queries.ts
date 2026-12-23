// The stories module's reads across core tables: the events that change a ticket's story.

import { type Db, stmt } from "../../data/db.ts";
import * as events from "../../data/tables/events.ts";

/** The events of `kinds` after `seq`, in order. */
export function eventsAfter(db: Db, kinds: readonly string[], seq: number, limit = 500): events.EventRow[] {
  return (
    stmt(db, `SELECT * FROM events WHERE seq > ? AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY seq LIMIT ?`).all(
      seq,
      ...kinds,
      limit,
    ) as Record<string, never>[]
  ).map((r) => events.table.decode(r) as events.EventRow);
}

export const lastSeq = (db: Db): number => (stmt(db, "SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;
