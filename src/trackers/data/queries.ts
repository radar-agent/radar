// The trackers module's reads across core tables: the events it follows, and the work that needs an issue.

import { type Db, stmt } from "../../data/db.ts";
import * as events from "../../data/tables/events.ts";

/** The events the trackers module acts on, after `seq`, in order. */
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

/** Open tickets in repos whose tracker requires issues, with no issue of that tracker their work is for and no
 *  exemption recorded: ids, oldest first. */
export const withoutIssue = (db: Db): string[] =>
  (
    stmt(
      db,
      `SELECT t.id FROM tickets t JOIN tracker_repos r ON r.repo = t.repo AND r.required = 1
        WHERE t.status IN ('todo', 'in_progress', 'review') AND t.type != 'epic'
          AND NOT EXISTS (SELECT 1 FROM ticket_links l WHERE l.ticket = t.id AND l.service = r.tracker AND l.role != 'context')
          AND NOT EXISTS (SELECT 1 FROM ticket_internal i WHERE i.ticket = t.id)
        ORDER BY t.created_at`,
    ).all() as { id: string }[]
  ).map((r) => r.id);

/** Links of open tickets whose record was last read before `before` (or never), oldest read first. */
export const staleLinks = (db: Db, before: number, limit: number): { ticket: string; service: string; key: string }[] =>
  stmt(
    db,
    `SELECT l.ticket, l.service, l.key FROM ticket_links l JOIN tickets t ON t.id = l.ticket
      WHERE t.status IN ('todo', 'in_progress', 'review') AND COALESCE(l.read_at, 0) < ?
      ORDER BY COALESCE(l.read_at, 0) LIMIT ?`,
  ).all(before, limit) as { ticket: string; service: string; key: string }[];
