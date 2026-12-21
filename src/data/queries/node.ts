// Queries for src/node/ (worker machines and the hub's worker API): what a machine ran, and how its runs ended.

import { type Db, stmt } from "../db.ts";

/** The last release of a ticket's run at `epoch`: who released it, and when. */
export function lastReleaseOfRun(db: Db, ticket: string, epoch: number): { actor: string; at: number } | undefined {
  return stmt(
    db,
    "SELECT actor, at FROM events WHERE ticket = ? AND kind = 'released' AND json_extract(payload, '$.epoch') = ? ORDER BY seq DESC LIMIT 1",
  ).get(ticket, epoch) as { actor: string; at: number } | undefined;
}

/** The branches of the tickets `machine` is working on now. */
export function machineBranches(db: Db, machine: string): string[] {
  return (
    stmt(
      db,
      "SELECT t.branch FROM tickets t JOIN workers w ON w.ticket = t.id AND w.epoch = t.claim_epoch WHERE w.machine = ? AND t.status = 'in_progress' AND t.claimed_by IS NOT NULL AND t.branch IS NOT NULL",
    ).all(machine) as { branch: string }[]
  ).map((r) => r.branch);
}

/** The runs `machine` started after `since`. */
export function machineRunsSince(db: Db, machine: string, since: number): { ticket: string; epoch: number }[] {
  return stmt(db, "SELECT ticket, epoch FROM workers WHERE machine = ? AND started_at > ?").all(machine, since) as {
    ticket: string;
    epoch: number;
  }[];
}

/** The event log's last seq (0 when empty): where a run on a worker machine starts shipping events from. */
export function lastEventSeq(db: Db): number {
  return (stmt(db, "SELECT COALESCE(MAX(seq), 0) AS n FROM events").get() as { n: number }).n;
}

export type ShippableToolCall = { seq: number; sig: string; what: string; kind: string; at: number };

/** A run's tool calls recorded here after `after`, in order, for the hub. */
export function shippableToolCalls(db: Db, ticket: string, epoch: number, after: number): ShippableToolCall[] {
  return stmt(db, "SELECT seq, sig, what, kind, at FROM tool_calls WHERE ticket = ? AND epoch = ? AND seq > ? ORDER BY seq").all(
    ticket,
    epoch,
    after,
  ) as ShippableToolCall[];
}

/** A ticket's events the hub wants (stuck, tool_denied, service_call, ruling_candidate) after `after`, in order. */
export function shippableEvents(db: Db, ticket: string, after: number): { seq: number; kind: string; payload: string }[] {
  return stmt(
    db,
    "SELECT seq, kind, payload FROM events WHERE ticket = ? AND seq > ? AND kind IN ('stuck','tool_denied','service_call','ruling_candidate') ORDER BY seq",
  ).all(ticket, after) as { seq: number; kind: string; payload: string }[];
}
