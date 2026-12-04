// Queries for asks (src/inbox/asks.ts) that read more than the asks table.

import { type Db, stmt } from "../db.ts";

/** Tickets whose worker stopped to ask (in review, outcome "asked") with no ask left open, by id; just `ticket` when given. */
export function askedTicketsAnswered(db: Db, ticket?: string): string[] {
  return (
    stmt(
      db,
      `SELECT id FROM tickets t WHERE status = 'review' AND outcome = 'asked' ${ticket ? "AND id = ?" : ""}
       AND NOT EXISTS (SELECT 1 FROM asks a WHERE a.ticket = t.id AND a.status = 'open') ORDER BY id`,
    ).all(...(ticket ? [ticket] : [])) as { id: string }[]
  ).map((r) => r.id);
}
