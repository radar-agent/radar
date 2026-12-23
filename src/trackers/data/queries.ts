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

/** Open epics with no issue of their own and no exemption, one of whose children has an issue: ids, oldest first. */
export const epicsWithoutIssue = (db: Db): string[] =>
  (
    stmt(
      db,
      `SELECT t.id FROM tickets t
        WHERE t.type = 'epic' AND t.status NOT IN ('done', 'cancelled')
          AND NOT EXISTS (SELECT 1 FROM ticket_links l WHERE l.ticket = t.id AND l.role != 'context')
          AND NOT EXISTS (SELECT 1 FROM ticket_internal i WHERE i.ticket = t.id)
          AND EXISTS (SELECT 1 FROM relations r JOIN ticket_links c ON c.ticket = r.dst AND c.role != 'context'
                       WHERE r.src = t.id AND r.kind = 'parent_of')
        ORDER BY t.created_at`,
    ).all() as { id: string }[]
  ).map((r) => r.id);

/** Open tickets with no issue and no exemption, not proposals, that block or are blocked by open work with an issue:
 *  ids, oldest first. Filed so the tracker shows what holds that work up, or what it holds up. */
export const blockingWithoutIssue = (db: Db): string[] =>
  (
    stmt(
      db,
      `SELECT DISTINCT t.id, t.created_at FROM tickets t
         JOIN relations r ON r.kind = 'blocks' AND (r.src = t.id OR r.dst = t.id)
         JOIN tickets o ON o.id = CASE WHEN r.src = t.id THEN r.dst ELSE r.src END
         JOIN ticket_links ol ON ol.ticket = o.id AND ol.role != 'context'
        WHERE t.status IN ('backlog', 'todo', 'in_progress', 'review') AND o.status NOT IN ('done', 'cancelled')
          AND NOT EXISTS (SELECT 1 FROM json_each(t.labels) WHERE value = 'proposed')
          AND NOT EXISTS (SELECT 1 FROM ticket_links l WHERE l.ticket = t.id AND l.role != 'context')
          AND NOT EXISTS (SELECT 1 FROM ticket_internal i WHERE i.ticket = t.id)
        ORDER BY t.created_at`,
    ).all() as { id: string }[]
  ).map((r) => r.id);

/** Open tickets with an issue Radar filed, in `repo` or in any: ids, oldest first. */
export const openFiled = (db: Db, repo: string | null): string[] =>
  (
    stmt(
      db,
      `SELECT DISTINCT t.id FROM tickets t JOIN ticket_links l ON l.ticket = t.id AND l.filed = 1
        WHERE t.status NOT IN ('done', 'cancelled') AND (? IS NULL OR t.repo = ?)
        ORDER BY t.created_at`,
    ).all(repo, repo) as { id: string }[]
  ).map((r) => r.id);

/** Links of open tickets whose record was last read before `before` (or never), oldest read first. */
export const staleLinks = (db: Db, before: number, limit: number): { ticket: string; service: string; key: string }[] =>
  stmt(
    db,
    `SELECT l.ticket, l.service, l.key FROM ticket_links l JOIN tickets t ON t.id = l.ticket
      WHERE t.status IN ('todo', 'in_progress', 'review') AND COALESCE(l.read_at, 0) < ?
      ORDER BY COALESCE(l.read_at, 0) LIMIT ?`,
  ).all(before, limit) as { ticket: string; service: string; key: string }[];
