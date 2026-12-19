// Queries for asks (src/inbox/asks.ts) that read more than the asks table.

import { unwrapProse } from "../../lib/prose.ts";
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
  stmt(db, "SELECT id FROM asks WHERE ticket = ? AND status = 'open' AND question = ? ORDER BY created_at LIMIT 1").get(
    ticket,
    unwrapProse(question),
  ) as { id: string } | undefined;

/** The oldest open ask whose context has a reference starting with `prefix`, if any. */
export const openAskWithRefPrefix = (db: Db, prefix: string): string | null =>
  (
    stmt(
      db,
      "SELECT id FROM asks WHERE status = 'open' AND EXISTS (SELECT 1 FROM json_each(asks.context) WHERE substr(value, 1, length(?1)) = ?1) ORDER BY created_at LIMIT 1",
    ).get(prefix) as { id: string } | undefined
  )?.id ?? null;

/** Open asks about `subject`: those whose context has the ref `subject`, or one starting `subject|` (the same subject
 *  at some state, such as a PR at a head). */
export const openAsksAbout = (db: Db, subject: string): string[] =>
  (
    stmt(
      db,
      "SELECT id FROM asks WHERE status = 'open' AND EXISTS (SELECT 1 FROM json_each(asks.context) WHERE value = ?1 OR substr(value, 1, length(?1) + 1) = ?1 || '|') ORDER BY created_at",
    ).all(subject) as { id: string }[]
  ).map((r) => r.id);

/** Asks answered with option `choice` whose context has a ref starting `prefix`: the ask and that ref. */
export const answeredWithRefPrefix = (db: Db, prefix: string, choice: number): { id: string; ref: string }[] =>
  stmt(
    db,
    `SELECT asks.id AS id, j.value AS ref FROM asks, json_each(asks.context) j
      WHERE asks.status = 'answered' AND asks.choice = ?2 AND substr(j.value, 1, length(?1)) = ?1 ORDER BY asks.answered_at`,
  ).all(prefix, choice) as { id: string; ref: string }[];

/** Asks whose answer's close of a PR failed (`pr_close_failed`): not tried again. */
export const closeFailedAsks = (db: Db): Set<string> =>
  new Set(
    (
      stmt(db, "SELECT DISTINCT json_extract(payload, '$.ask') AS ask FROM events WHERE kind = 'pr_close_failed'").all() as {
        ask: string | null;
      }[]
    ).flatMap((r) => (r.ask ? [r.ask] : [])),
  );

/** Tickets with an open ask the person is to answer. */
export const ticketsAskingPerson = (db: Db): string[] =>
  (
    stmt(db, "SELECT DISTINCT ticket FROM asks WHERE status = 'open' AND for_whom = 'person' AND ticket IS NOT NULL").all() as {
      ticket: string;
    }[]
  ).map((r) => r.ticket);
