// Queries for src/tasks/tickets.ts: the ticket list, the ready queue, blockers and children (joins over tickets and
// relations), and a ticket's events as stored.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { OPEN } from "../sql.ts";
import type { Raw } from "../table.ts";
import { type TicketRow, table as tickets } from "../tables/tickets.ts";

/** Tickets with these statuses (all when none) in this repo (any when none): working ones first, then review, todo,
 *  backlog, then closed; by priority, then age. */
export function listTicketRows(db: Db, o: { status?: readonly string[]; repo?: string } = {}): TicketRow[] {
  const where: string[] = [];
  const args: string[] = [];
  if (o.status?.length) {
    where.push(`status IN (${o.status.map(() => "?").join(",")})`);
    args.push(...o.status);
  }
  if (o.repo) {
    where.push("repo = ?");
    args.push(o.repo);
  }
  const sql = `SELECT * FROM tickets ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'review' THEN 1 WHEN 'todo' THEN 2 WHEN 'backlog' THEN 3 ELSE 4 END,
    priority, created_at`;
  return (stmt(db, sql).all(...args) as Raw[]).map(tickets.decode);
}

/** Open tickets with an edge of one of `kinds` into `id` (its unresolved blockers, for kinds ["blocks"]). */
export function openSourcesOf(db: Db, id: string, kinds: readonly string[]): TicketRow[] {
  const rows = stmt(
    db,
    `SELECT t.* FROM relations r JOIN tickets t ON t.id = r.src
       WHERE r.dst = ? AND r.kind IN (${kinds.map(() => "?").join(",")}) AND t.${OPEN}`,
  ).all(id, ...kinds) as Raw[];
  return rows.map(tickets.decode);
}

/** A ready ticket's row, with how many open tickets it unblocks. */
export type ReadyRow = TicketRow & { unblocks: number };

/** Tickets ready to start (todo, or held by a run that wants a worker), best first: priority, then how many open tickets each unblocks, then age. An epic is never
 *  ready: it's a container, and its children are the work. */
export function readyTicketRows(db: Db, now: number, repo: string | null): ReadyRow[] {
  const rows = stmt(
    db,
    `SELECT t.*,
         (SELECT COUNT(*) FROM relations r JOIN tickets d ON d.id = r.dst
            WHERE r.src = t.id AND r.kind = 'blocks' AND d.${OPEN}) AS unblocks
       FROM tickets t
       WHERE (t.status = 'todo' OR (t.status = 'in_progress' AND t.wants_worker = 1))
         AND t.type != 'epic'
         AND (t.defer_until IS NULL OR t.defer_until <= ?)
         AND (t.claimed_by IS NULL OR t.lease_expires_at < ?)
         AND (? IS NULL OR t.repo = ?)
         AND NOT EXISTS (
           SELECT 1 FROM relations r JOIN tickets b ON b.id = r.src
           WHERE r.dst = t.id AND r.kind = 'blocks' AND b.${OPEN})
       ORDER BY t.priority, unblocks DESC, t.created_at, t.rowid`,
  ).all(now, now, repo, repo) as Raw[];
  return rows.map(tickets.decode) as ReadyRow[];
}

/** The open children of `id` (parent_of edges out of it), as ids. */
export function openChildIds(db: Db, id: string): string[] {
  return (
    stmt(db, `SELECT t.id FROM relations r JOIN tickets t ON t.id = r.dst WHERE r.src = ? AND r.kind = 'parent_of' AND t.${OPEN}`).all(
      id,
    ) as {
      id: string;
    }[]
  ).map((r) => r.id);
}

/** What a claim needs of a repo to name a branch. */
export function repoBranchInfo(db: Db, repo: string): { branch_prefix: string; path: string } | undefined {
  return stmt(db, "SELECT branch_prefix, path FROM repos WHERE name = ?").get(repo) as { branch_prefix: string; path: string } | undefined;
}

/** An event as stored: its payload is the JSON text. */
export const StoredEvent = Type.Object({
  seq: Type.Integer(),
  ticket: Type.Union([Type.String(), Type.Null()]),
  actor: Type.String(),
  kind: Type.String(),
  payload: Type.String(),
  at: Type.Integer(),
});
export type StoredEvent = Static<typeof StoredEvent>;

/** A ticket's events (or everyone's, for null), newest first, at most `limit`. */
export function eventsOf(db: Db, id: string | null, limit: number): StoredEvent[] {
  return (
    id
      ? stmt(db, "SELECT * FROM events WHERE ticket = ? ORDER BY seq DESC LIMIT ?").all(id, limit)
      : stmt(db, "SELECT * FROM events ORDER BY seq DESC LIMIT ?").all(limit)
  ) as StoredEvent[];
}

/** A ticket's events of these kinds, oldest first. */
export function ticketEventsOfKinds(db: Db, id: string, kinds: readonly string[]): StoredEvent[] {
  return stmt(db, "SELECT * FROM events WHERE ticket = ? AND kind IN (SELECT value FROM json_each(?)) ORDER BY seq").all(
    id,
    JSON.stringify(kinds),
  ) as StoredEvent[];
}

/** Events matching every filter given, newest first, at most `limit`: the filters are applied before the limit, so a
 *  rare kind is found however far back it is. `actor` matches any part of it (`via ui`, `human:`). */
export function searchEvents(
  db: Db,
  f: { ticket?: string | null; kind?: string | null; actor?: string | null; since?: number | null; limit: number },
): StoredEvent[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.ticket) where.push("ticket = ?") && args.push(f.ticket);
  if (f.kind) where.push("kind = ?") && args.push(f.kind);
  if (f.actor) where.push("instr(actor, ?) > 0") && args.push(f.actor);
  if (f.since != null) where.push("at >= ?") && args.push(f.since);
  return stmt(db, `SELECT * FROM events${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ?`).all(
    ...args,
    f.limit,
  ) as StoredEvent[];
}

export type Release = { seq: number; at: number; payload: Record<string, unknown>; quick: boolean | null };

/** A ticket's releases up to event `seq` (every one, when null), newest first, at most `limit`: each one's payload,
 *  and whether the agent exit just before it (since the release before) died quick, or null when there was none. */
export function releasesOf(db: Db, id: string, seq: number | null, limit: number): Release[] {
  return (
    stmt(
      db,
      `SELECT r.seq, r.at, r.payload, (
         SELECT json_extract(x.payload, '$.quick') FROM events x WHERE x.kind = 'agent_exit' AND x.ticket = r.ticket AND x.seq < r.seq
           AND x.seq > COALESCE((SELECT MAX(p.seq) FROM events p WHERE p.kind = 'released' AND p.ticket = r.ticket AND p.seq < r.seq), 0)
         ORDER BY x.seq DESC LIMIT 1) AS quick
       FROM events r WHERE r.kind = 'released' AND r.ticket = ? AND r.seq <= ? ORDER BY r.seq DESC LIMIT ?`,
    ).all(id, seq ?? Number.MAX_SAFE_INTEGER, limit) as { seq: number; at: number; payload: string; quick: number | null }[]
  ).map((r) => ({
    seq: r.seq,
    at: r.at,
    payload: JSON.parse(r.payload) as Record<string, unknown>,
    quick: r.quick === null ? null : r.quick === 1,
  }));
}
