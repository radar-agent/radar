// Queries the fleet view (src/ui/fleet.ts) reads: a window's events, runs and tickets, the ledger's numbers for its
// agents, and one agent's panel.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";

/** An event as the fleet reads it (payload as stored: the view parses it tolerantly). */
export const FleetEvent = Type.Object({
  seq: Type.Integer(),
  at: Type.Integer(),
  actor: Type.String(),
  kind: Type.String(),
  ticket: Nullable(Type.String()),
  payload: Type.String(),
});
export type FleetEvent = Static<typeof FleetEvent>;

/** Events of `kinds` between `since` and `now`, in order. */
export function eventsInWindow(db: Db, since: number, now: number, kinds: readonly string[]): FleetEvent[] {
  return stmt(
    db,
    `SELECT seq, at, actor, kind, ticket, payload FROM events WHERE at >= ? AND at <= ? AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY seq`,
  ).all(since, now, ...kinds) as FleetEvent[];
}

export const FleetRun = Type.Object({
  ticket: Type.String(),
  epoch: Type.Integer(),
  started_at: Type.Integer(),
  ended_at: Nullable(Type.Integer()),
  outcome: Nullable(Type.String()),
  route: Nullable(Type.String()),
  machine: Nullable(Type.String()),
  role: Nullable(Type.String()),
});
export type FleetRun = Static<typeof FleetRun>;

/** Runs that overlap the window (started by `now`, not ended before `since`), oldest first. */
export function runsInWindow(db: Db, since: number, now: number): FleetRun[] {
  return stmt(
    db,
    `SELECT w.ticket, w.epoch, w.started_at, w.ended_at, w.outcome, w.route, w.machine, w.role FROM workers w
      WHERE w.started_at <= ? AND (w.ended_at IS NULL OR w.ended_at >= ?) ORDER BY w.started_at`,
  ).all(now, since) as FleetRun[];
}

/** A ticket's fields the fleet shows (labels as stored: the view parses them only when it needs a stream). */
export const FleetTicket = Type.Object({
  id: Type.String(),
  title: Type.String(),
  status: Type.String(),
  role: Nullable(Type.String()),
  stage: Nullable(Type.String()),
  repo: Nullable(Type.String()),
  stream: Nullable(Type.String()),
  labels: Type.String(),
  last_error: Nullable(Type.String()),
  assignee: Nullable(Type.String()),
  brief: Nullable(Type.String()),
  outcome: Nullable(Type.String()),
  type: Type.String(),
});
export type FleetTicket = Static<typeof FleetTicket>;

const TICKET_COLS = "id, title, status, role, stage, repo, stream, labels, last_error, assignee, brief, outcome, type";

/** The tickets with these ids (call with at most a few hundred). */
export function ticketsByIds(db: Db, ids: readonly string[]): FleetTicket[] {
  return stmt(db, `SELECT ${TICKET_COLS} FROM tickets WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids) as FleetTicket[];
}

/** Tickets that wait on the person: in review, or with an open ask for them. */
export function ticketsWaitingOnPerson(db: Db): FleetTicket[] {
  return stmt(
    db,
    `SELECT ${TICKET_COLS} FROM tickets
      WHERE status = 'review' OR id IN (SELECT ticket FROM asks WHERE status = 'open' AND for_whom = 'person' AND ticket IS NOT NULL)`,
  ).all() as FleetTicket[];
}

/** Who an ask is for, by its id. */
export function askForWhom(db: Db, id: string): { for_whom?: string } | undefined {
  return stmt(db, "SELECT id, ticket, for_whom FROM asks WHERE id = ?").get(id) as { for_whom?: string } | undefined;
}

/** Open asks on tickets, counted by ticket and who they're for. */
export function openAskCounts(db: Db): { ticket: string; for_whom: string; n: number }[] {
  return stmt(
    db,
    "SELECT ticket, for_whom, COUNT(*) AS n FROM asks WHERE status = 'open' AND ticket IS NOT NULL GROUP BY ticket, for_whom",
  ).all() as {
    ticket: string;
    for_whom: string;
    n: number;
  }[];
}

/** Open asks for the person. */
export function personAskCount(db: Db): number {
  return (stmt(db, "SELECT COUNT(*) AS n FROM asks WHERE status = 'open' AND for_whom = 'person'").get() as { n: number }).n;
}

/** Tokens and steps (top-level requests) per ticket in the window, from the ledger. */
export function ledgerByTicket(
  db: Db,
  ids: readonly string[],
  since: number,
  now: number,
): { ticket: string; tokens: number; steps: number }[] {
  const q = ids.map(() => "?").join(",");
  return stmt(
    db,
    `SELECT ticket, COALESCE(SUM(input + cache_read + cache_write + output), 0) AS tokens, SUM(parent_tool IS NULL) AS steps FROM requests
        WHERE ticket IN (${q}) AND at >= ? AND at <= ? GROUP BY ticket`,
  ).all(...ids, since, now) as { ticket: string; tokens: number; steps: number }[];
}

/** Each ticket's context at its last top-level request (the gate's aside). */
export function lastContextByTicket(db: Db, ids: readonly string[]): { ticket: string; context: number; at: number }[] {
  const q = ids.map(() => "?").join(",");
  return stmt(
    db,
    `SELECT r.ticket, r.context, r.at FROM requests r JOIN (SELECT ticket, MAX(at) AS at FROM requests WHERE ticket IN (${q}) AND parent_tool IS NULL AND kind IS NOT 'gate' GROUP BY ticket) m
        ON m.ticket = r.ticket AND m.at = r.at WHERE r.parent_tool IS NULL`,
  ).all(...ids) as { ticket: string; context: number; at: number }[];
}

/** When the lead last acted, up to `now`. */
export function leadLastAt(db: Db, now: number): number | null {
  return (
    stmt(db, "SELECT MAX(at) AS at FROM events WHERE (actor = 'agent:lead' OR actor LIKE '% via lead') AND at <= ?").get(now) as {
      at: number | null;
    }
  ).at;
}

/** The lead's last top-level request: its context, when, and on what configuration. */
export function leadLastRequest(db: Db): { context: number; at: number; config: string | null } | undefined {
  return stmt(db, "SELECT context, at, config FROM requests WHERE role = 'lead' AND parent_tool IS NULL ORDER BY at DESC LIMIT 1").get() as
    | { context: number; at: number; config: string | null }
    | undefined;
}

/** A run's context at its last top-level request (the gate's aside). */
export function runLastContext(db: Db, ticket: string, epoch: number): { context: number; at: number } | undefined {
  return stmt(
    db,
    "SELECT context, at FROM requests WHERE ticket = ? AND epoch = ? AND parent_tool IS NULL AND kind IS NOT 'gate' ORDER BY at DESC LIMIT 1",
  ).get(ticket, epoch) as { context: number; at: number } | undefined;
}

/** A run's last tool call (resets aside). */
export function runLastStep(db: Db, ticket: string, epoch: number): { what: string; kind: string; at: number } | undefined {
  return stmt(db, "SELECT what, kind, at FROM tool_calls WHERE ticket = ? AND epoch = ? AND kind != 'reset' ORDER BY seq DESC LIMIT 1").get(
    ticket,
    epoch,
  ) as { what: string; kind: string; at: number } | undefined;
}

/** A ticket's most recently updated PR. */
export function ticketPr(db: Db, ticket: string): { key: string; number: number; url: string; state: string } | undefined {
  return stmt(db, "SELECT key, number, url, state FROM prs WHERE ticket = ? ORDER BY updated_at DESC LIMIT 1").get(ticket) as
    | { key: string; number: number; url: string; state: string }
    | undefined;
}
