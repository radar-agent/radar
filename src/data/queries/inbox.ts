// Queries the inbox (src/inbox/inbox.ts) reads: a review's PR, a PR being opened, and offline worker machines.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";

export const InboxPr = Type.Object({ key: Type.String(), url: Type.String(), state: Type.String() });
export type InboxPr = Static<typeof InboxPr>;

/** The PR for a ticket, by its ticket or its branch: an open one first, then the latest. */
export const prForTicket = (db: Db, ticket: string, branch: string) =>
  stmt(
    db,
    "SELECT key, url, state FROM prs WHERE ticket = ? OR (head_ref IS NOT NULL AND head_ref = ?) ORDER BY state = 'OPEN' DESC, updated_at DESC",
  ).get(ticket, branch) as InboxPr | undefined;

/** The latest of a ticket's PR-opening events (pr_opening, pr_created, pr_create_failed), its payload as stored. */
export const lastPrOpening = (db: Db, ticket: string) =>
  stmt(
    db,
    "SELECT kind, at, payload FROM events WHERE ticket = ? AND kind IN ('pr_opening','pr_created','pr_create_failed') ORDER BY seq DESC LIMIT 1",
  ).get(ticket) as { kind: string; at: number; payload: string } | undefined;

/** Tickets whose latest PR-opening event is a failure marked for retry (the pool was full), with when it failed. */
export const prOpeningsToRetry = (db: Db) =>
  stmt(
    db,
    `SELECT e.ticket AS ticket, e.at AS at, e.payload AS payload FROM events e
      WHERE e.kind = 'pr_create_failed' AND json_extract(e.payload, '$.retry') IS NOT NULL
        AND e.seq = (SELECT MAX(seq) FROM events x WHERE x.ticket = e.ticket AND x.kind IN ('pr_opening','pr_created','pr_create_failed'))`,
  ).all() as { ticket: string; at: number; payload: string }[];

/** Tickets whose latest PR opening is under way (`pr_opening`) or failed only for a full pool (`pr_create_failed` with
 *  `retry`): the latest such event of each. */
export const prOpeningsPending = (db: Db) =>
  stmt(
    db,
    `SELECT e.ticket AS ticket, e.kind AS kind, e.at AS at, e.payload AS payload FROM events e
      WHERE (e.kind = 'pr_opening' OR (e.kind = 'pr_create_failed' AND json_extract(e.payload, '$.retry') IS NOT NULL))
        AND e.seq = (SELECT MAX(seq) FROM events x WHERE x.ticket = e.ticket AND x.kind IN ('pr_opening','pr_created','pr_create_failed'))`,
  ).all() as { ticket: string; kind: string; at: number; payload: string }[];

export const OfflineNode = Type.Object({ name: Type.String(), last_seen: Nullable(Type.Integer()) });
export type OfflineNode = Static<typeof OfflineNode>;

/** Joined worker machines Radar has noted offline. */
export const offlineNodes = (db: Db) =>
  stmt(
    db,
    "SELECT name, last_seen FROM machines WHERE kind = 'node' AND token_hash IS NOT NULL AND noted_online = 0",
  ).all() as OfflineNode[];

/** The last machine_offline event by `actor` (`machine:<name>`), its payload parsed. */
export function lastMachineOffline(db: Db, actor: string): { payload: Record<string, unknown> } | undefined {
  const r = stmt(db, "SELECT payload FROM events WHERE actor = ? AND kind = 'machine_offline' ORDER BY seq DESC LIMIT 1").get(actor) as
    | { payload: string }
    | undefined;
  return r ? { payload: JSON.parse(r.payload) as Record<string, unknown> } : undefined;
}

/** The ten latest events by `actor`, newest first. */
export const recentEventsBy = (db: Db, actor: string) =>
  stmt(db, "SELECT at, kind FROM events WHERE actor = ? ORDER BY seq DESC LIMIT 10").all(actor) as { at: number; kind: string }[];
