// Queries for the lead's news (src/lead/wake.ts). They run at the end of every lead turn, so each is one cached
// statement reading only the columns the news needs.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";

export const NewsEvent = Type.Object({
  seq: Type.Integer(),
  at: Type.Integer(),
  actor: Type.String(),
  kind: Type.String(),
  ticket: Nullable(Type.String()),
  payload: Type.String(),
});
export type NewsEvent = Static<typeof NewsEvent>;

/** The event kinds core makes news of; modules add theirs (src/lead/wake.ts, NEWS). */
export const LEAD_NEWS_KINDS = [
  "released",
  "asked",
  "tool_denied",
  "deps_failed",
  "pr_settled",
  "pr_closed",
  "pr_gone_before_start",
  "pr_base_build",
  "pr_superseded",
  "pr_escalated",
  "pr_review_drafted",
  "pr_reviewed",
  "pr_rerequested",
  "pr_rerequest_failed",
  "secret_exposed",
  "meeting_read",
  "time_due",
  "ingest_failed",
  "pr_create_failed",
  "pr_close_failed",
  "rule_departed",
  "pr_stepback",
  "review_stepback",
  "workers_held",
  "budget_reached",
  "answered",
  "answers_in",
  "ask_escalated",
  "landed",
  "land_conflict",
  "trunk_push_failed",
  "machine_offline",
  "machine_online",
  "machine_refused",
  "run_salvaged",
  "setup_failed",
  "docker_over",
  "slot_broken",
  "stream_starved",
  "chain_dead",
  "parked_planned",
  "stream_hold_overdue",
  "plan_applied",
  "plan_failed",
  "lead_pending",
] as const;

/** Events after `after` of the given kinds, in order, payloads as stored. */
export const leadNewsEvents = (db: Db, after: number, kinds: readonly string[]) =>
  stmt(
    db,
    "SELECT seq, at, actor, kind, ticket, payload FROM events WHERE seq > ? AND kind IN (SELECT value FROM json_each(?)) ORDER BY seq",
  ).all(after, JSON.stringify(kinds)) as NewsEvent[];

/** The last event's seq (0 for an empty log). */
export const lastEventSeq = (db: Db) => (stmt(db, "SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;

export const ticketTitle = (db: Db, id: string) =>
  (stmt(db, "SELECT title FROM tickets WHERE id = ?").get(id) as { title: string } | undefined)?.title;

export const TicketState = Type.Object({
  status: Type.String(),
  last_error: Nullable(Type.String()),
  attempts: Type.Integer(),
  handoff: Type.String(),
  assignee: Nullable(Type.String()),
  outcome: Nullable(Type.String()),
});
export type TicketState = Static<typeof TicketState>;

export const ticketState = (db: Db, id: string) =>
  stmt(db, "SELECT status, last_error, attempts, handoff, assignee, outcome FROM tickets WHERE id = ?").get(id) as TicketState | undefined;

export const ticketOutcome = (db: Db, id: string) =>
  (stmt(db, "SELECT outcome FROM tickets WHERE id = ?").get(id) as { outcome: string | null } | undefined)?.outcome;

/** The payload of a ticket's last land_failed event, as stored. */
export const lastLandFailedPayload = (db: Db, ticket: string) =>
  (
    stmt(db, "SELECT payload FROM events WHERE kind = 'land_failed' AND ticket = ? ORDER BY seq DESC LIMIT 1").get(ticket) as
      | { payload: string }
      | undefined
  )?.payload;

/** Whether the ticket landed (or hit a land conflict) after event `seq`. */
export const landedSince = (db: Db, ticket: string, seq: number) =>
  stmt(db, "SELECT 1 FROM events WHERE kind IN ('landed', 'land_conflict') AND ticket = ? AND seq > ?").get(ticket, seq) !== undefined;

/** Whether the ticket's answers came in (it went back on the queue) after event `seq`. */
export const answersInSince = (db: Db, ticket: string, seq: number) =>
  stmt(db, "SELECT 1 FROM events WHERE kind = 'answers_in' AND ticket = ? AND seq > ?").get(ticket, seq) !== undefined;

export const askQuestion = (db: Db, id: string) =>
  (stmt(db, "SELECT question FROM asks WHERE id = ?").get(id) as { question: string } | undefined)?.question;
