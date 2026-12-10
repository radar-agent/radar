// Queries for the lead's own pages (src/lead/): the messages typed to it.

import { type Db, stmt } from "../db.ts";

/** The web UI's message events for the lead (sent, typed, dropped) since `since`, in order, payloads as stored. A
 *  delivery record (`lead_message` with an `outcome`: src/lead/deliver.ts) isn't one of them. */
export const leadMessageEvents = (db: Db, since: number) =>
  stmt(
    db,
    `SELECT at, actor, kind, payload FROM events
     WHERE kind IN ('lead_message', 'lead_message_typed', 'lead_message_dropped')
       AND NOT (kind = 'lead_message' AND json_extract(payload, '$.outcome') IS NOT NULL)
       AND at > ? ORDER BY seq`,
  ).all(since) as { at: number; actor: string; kind: string; payload: string }[];

/** Every delivery into the lead's tab since `since` (`lead_message` with an outcome), oldest first, payloads parsed. */
export const leadDeliveries = (db: Db, since: number) =>
  (
    stmt(
      db,
      "SELECT seq, at, actor, payload FROM events WHERE kind = 'lead_message' AND json_extract(payload, '$.outcome') IS NOT NULL AND at > ? ORDER BY seq",
    ).all(since) as { seq: number; at: number; actor: string; payload: string }[]
  ).map((r) => ({
    ...r,
    p: JSON.parse(r.payload) as { outcome: string; via?: string; text?: string; why?: string; ref?: string },
  }));

/** The lead's last switch of configuration (`lead_switched`), its payload parsed; undefined before any. */
export function lastLeadSwitch(db: Db): { seq: number; at: number; p: { from?: string; to?: string; why?: string } } | undefined {
  const r = stmt(db, "SELECT seq, at, payload FROM events WHERE kind = 'lead_switched' ORDER BY seq DESC LIMIT 1").get() as
    | { seq: number; at: number; payload: string }
    | undefined;
  return r ? { seq: r.seq, at: r.at, p: JSON.parse(r.payload) as { from?: string; to?: string; why?: string } } : undefined;
}

/** What changes when the lead starts a session or switches configuration: the newest `lead-started` row and
 *  `lead_switched` event, as one string (cheap: two index lookups). */
export function leadMarker(db: Db): string {
  const a = stmt(db, "SELECT MAX(at) AS at FROM job_runs WHERE job = 'lead-started'").get() as { at: number | null };
  const b = stmt(db, "SELECT MAX(seq) AS seq FROM events WHERE kind = 'lead_switched'").get() as { seq: number | null };
  return `${a.at ?? 0}:${b.seq ?? 0}`;
}

/** What the lead did since `since` (its own commands, recorded as `agent:lead` or `<you> via lead`), oldest first, at
 *  most `limit`: kinds and tickets only. */
export const leadActionsSince = (db: Db, since: number, limit = 30) =>
  stmt(
    db,
    `SELECT at, kind, ticket FROM events
     WHERE (actor = 'agent:lead' OR actor LIKE '% via lead') AND at >= ?
       AND kind NOT IN ('lead_switched', 'agent_exit', 'lead_message') ORDER BY seq LIMIT ?`,
  ).all(since, limit) as { at: number; kind: string; ticket: string | null }[];

/** The ids each `lead_pending` reminder since `since` listed: what the lead was reminded of lately (src/lead/pending.ts). */
export const remindedSince = (db: Db, since: number): string[] =>
  (stmt(db, `SELECT payload FROM events WHERE kind = 'lead_pending' AND at >= ? ORDER BY seq`).all(since) as { payload: string }[]).flatMap(
    (r) => ((JSON.parse(r.payload) as { items?: { id: string }[] }).items ?? []).map((i) => i.id),
  );
