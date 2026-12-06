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

/** The latest ask whose context names `ref` exactly, if any (open or not). */
export const askWithRef = (db: Db, ref: string): { id: string; status: string } | undefined =>
  stmt(
    db,
    "SELECT id, status FROM asks WHERE EXISTS (SELECT 1 FROM json_each(asks.context) WHERE value = ?) ORDER BY created_at DESC LIMIT 1",
  ).get(ref) as { id: string; status: string } | undefined;

/** An open ask on `ticket` with this exact question, if one is waiting. */
export const openAskLike = (db: Db, ticket: string, question: string): { id: string } | undefined =>
  stmt(db, "SELECT id FROM asks WHERE ticket = ? AND status = 'open' AND question = ? ORDER BY created_at LIMIT 1").get(ticket, question) as
    | { id: string }
    | undefined;

/** The oldest open ask whose context has a reference starting with `prefix`, if any. */
export const openAskWithRefPrefix = (db: Db, prefix: string): string | null =>
  (
    stmt(
      db,
      "SELECT id FROM asks WHERE status = 'open' AND EXISTS (SELECT 1 FROM json_each(asks.context) WHERE substr(value, 1, length(?1)) = ?1) ORDER BY created_at LIMIT 1",
    ).get(prefix) as { id: string } | undefined
  )?.id ?? null;

/** Tickets with an open ask the person is to answer. */
export const ticketsAskingPerson = (db: Db): string[] =>
  (
    stmt(db, "SELECT DISTINCT ticket FROM asks WHERE status = 'open' AND for_whom = 'person' AND ticket IS NOT NULL").all() as {
      ticket: string;
    }[]
  ).map((r) => r.ticket);
