// Queries the work views (src/ui/work.ts) read: the work graph, a stream's header and its page.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";

/** A ticket as the work graph reads it (labels as stored: the graph parses them only when it needs a stream). */
export const GraphTicket = Type.Object({
  id: Type.String(),
  title: Type.String(),
  type: Type.String(),
  status: Type.String(),
  priority: Type.Integer(),
  repo: Nullable(Type.String()),
  base: Nullable(Type.String()),
  stream: Nullable(Type.String()),
  role: Nullable(Type.String()),
  stage: Nullable(Type.String()),
  labels: Type.String(),
  attempts: Type.Integer(),
  last_error: Nullable(Type.String()),
  assignee: Nullable(Type.String()),
  updated_at: Type.Integer(),
});
export type GraphTicket = Static<typeof GraphTicket>;

export function graphTickets(db: Db): GraphTicket[] {
  return stmt(
    db,
    "SELECT id, title, type, status, priority, repo, base, stream, role, stage, labels, attempts, last_error, assignee, updated_at FROM tickets",
  ).all() as GraphTicket[];
}

/** Every blocks and parent_of edge. */
export function graphEdges(db: Db): { src: string; dst: string; kind: "blocks" | "parent_of" }[] {
  return stmt(db, "SELECT src, dst, kind FROM relations WHERE kind IN ('blocks','parent_of')").all() as {
    src: string;
    dst: string;
    kind: "blocks" | "parent_of";
  }[];
}

/** Open asks per ticket. */
export function openAsksByTicket(db: Db): { ticket: string; n: number }[] {
  return stmt(db, "SELECT ticket, COUNT(*) AS n FROM asks WHERE status = 'open' AND ticket IS NOT NULL GROUP BY ticket").all() as {
    ticket: string;
    n: number;
  }[];
}

/** The live run of each in-progress ticket. */
export function liveRuns(
  db: Db,
): { ticket: string; started_at: number; route: string | null; machine: string | null; role: string | null }[] {
  return stmt(
    db,
    `SELECT w.ticket, w.started_at, w.route, w.machine, w.role FROM workers w JOIN tickets t ON t.id = w.ticket
      WHERE w.ended_at IS NULL AND t.status = 'in_progress' AND t.claimed_by IS NOT NULL AND w.epoch = t.claim_epoch`,
  ).all() as { ticket: string; started_at: number; route: string | null; machine: string | null; role: string | null }[];
}

/** PRs that belong to a ticket, oldest update first (so the latest wins in a map). */
export function ticketPrs(db: Db): { key: string; url: string; state: string; ticket: string }[] {
  return stmt(db, "SELECT key, url, state, ticket FROM prs WHERE ticket IS NOT NULL ORDER BY updated_at").all() as {
    key: string;
    url: string;
    state: string;
    ticket: string;
  }[];
}

/** Rounds run per PR (pr_round events by their payload's pr). */
export function roundsByPr(db: Db): { pr: string; n: number }[] {
  return stmt(db, "SELECT json_extract(payload, '$.pr') AS pr, COUNT(*) AS n FROM events WHERE kind = 'pr_round' GROUP BY 1").all() as {
    pr: string;
    n: number;
  }[];
}

/** A stream's (`general` for General's) latest drive news since `since` (payload as stored). */
export function streamNews(
  db: Db,
  since: number,
  general: string,
  stream: string,
): { kind: string; at: number; payload: string } | undefined {
  return stmt(
    db,
    `SELECT kind, at, payload FROM events WHERE kind IN ('stream_starved','chain_dead','parked_planned','stream_hold_overdue') AND at > ?
       AND COALESCE(json_extract(payload, '$.stream'), ?) = ? ORDER BY seq DESC LIMIT 1`,
  ).get(since, general, stream) as { kind: string; at: number; payload: string } | undefined;
}

/** `(?,…)` for `ids`, or `('')` (matches nothing) when there are none. */
const inList = (ids: readonly string[]) => (ids.length ? `(${ids.map(() => "?").join(",")})` : "('')");

/** Who filed each ticket. */
export function filedBy(db: Db, ids: readonly string[]): { id: string; actor: string }[] {
  return stmt(db, `SELECT id, created_by AS actor FROM tickets WHERE id IN ${inList(ids)}`).all(...ids) as { id: string; actor: string }[];
}

/** Who queued each ticket (moved it to todo), in order. */
export function queuedBy(db: Db, ids: readonly string[]): { ticket: string; actor: string }[] {
  return stmt(
    db,
    `SELECT ticket, actor FROM events WHERE kind = 'status' AND json_extract(payload, '$.to') = 'todo' AND ticket IN ${inList(ids)} ORDER BY seq`,
  ).all(...ids) as { ticket: string; actor: string }[];
}

/** The configurations each role ran on for these tickets, newest first. */
export function roleConfigs(db: Db, ids: readonly string[]): { role: string; config: string }[] {
  return stmt(
    db,
    `SELECT role, config FROM requests WHERE ticket IN ${inList(ids)} AND config IS NOT NULL GROUP BY role, config ORDER BY MAX(at) DESC`,
  ).all(...ids) as { role: string; config: string }[];
}

/** A ticket's current run's requests and tokens, from the ledger. */
export function currentRunLedger(db: Db, ticket: string): { requests: number; tokens: number } {
  return stmt(
    db,
    `SELECT COUNT(*) AS requests, COALESCE(SUM(input + cache_read + cache_write + output), 0) AS tokens FROM requests r JOIN tickets t ON t.id = r.ticket
        WHERE r.ticket = ? AND r.epoch = t.claim_epoch`,
  ).get(ticket) as { requests: number; tokens: number };
}

/** A ticket's current run's context at its last top-level request. */
export function currentRunContext(db: Db, ticket: string): { context: number } | undefined {
  return stmt(
    db,
    "SELECT r.context FROM requests r JOIN tickets t ON t.id = r.ticket WHERE r.ticket = ? AND r.epoch = t.claim_epoch AND r.parent_tool IS NULL ORDER BY r.seq DESC LIMIT 1",
  ).get(ticket) as { context: number } | undefined;
}

/** The latest messages told to these tickets' workers. */
export function tellsTo(db: Db, ids: readonly string[]): { at: number; ticket: string; sender: string; text: string }[] {
  return stmt(db, `SELECT at, ticket, sender, text FROM worker_messages WHERE ticket IN ${inList(ids)} ORDER BY at DESC LIMIT 40`).all(
    ...ids,
  ) as { at: number; ticket: string; sender: string; text: string }[];
}

/** The latest timeline events of these tickets (payload as stored). */
export function timelineEvents(
  db: Db,
  ids: readonly string[],
): { at: number; ticket: string; sender: string; kind: string; payload: string }[] {
  return stmt(
    db,
    `SELECT at, ticket, actor AS sender, kind, payload FROM events WHERE ticket IN ${inList(ids)}
      AND kind IN ('created','claimed','handback','gate','pr_round','asked','landed','released') ORDER BY seq DESC LIMIT 60`,
  ).all(...ids) as { at: number; ticket: string; sender: string; kind: string; payload: string }[];
}

/** How many messages these tickets' workers were told. */
export function tellCount(db: Db, ids: readonly string[]): number {
  return (stmt(db, `SELECT COUNT(*) AS n FROM worker_messages WHERE ticket IN ${inList(ids)}`).get(...ids) as { n: number }).n;
}
