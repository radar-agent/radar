// Queries the conductor and its workers read (src/conductor/): holds and probes from the event log, what's running
// where, the clock's due items, plans for small models, and what a run's events say (stops, hand-backs, releases).

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { ACCOUNT_SQL, WORKER_ACCOUNT_SQL } from "../sql.ts";
import { Nullable } from "../table.ts";

type Payload = Record<string, unknown>;
const parsed = (p: string): Payload => JSON.parse(p) as Payload;

// ------------------------------------------------------------------------------------------------- holds and probes

/** SQL matching an event whose payload's route is on model `?2` of connection `?1` (`harness/connection/model`, with or
 *  without `@effort`); binds the prefix twice. */
const ON_MODEL = "(json_extract(payload, '$.route') = ? OR substr(json_extract(payload, '$.route'), 1, length(?) + 1) = ? || '@')";
const onModel = (account: string, model: string) => {
  const p = `${account}/${model}`;
  return [p, p, p];
};

/** The newest agent exit (on this connection, when one is given), its payload parsed. */
export function lastAgentExit(db: Db, account?: string): { seq: number; at: number; payload: Payload } | undefined {
  const r = (
    account === undefined
      ? stmt(db, "SELECT seq, at, payload FROM events WHERE kind = 'agent_exit' ORDER BY seq DESC LIMIT 1").get()
      : stmt(db, `SELECT seq, at, payload FROM events WHERE kind = 'agent_exit' AND ${ACCOUNT_SQL} = ? ORDER BY seq DESC LIMIT 1`).get(
          account,
        )
  ) as { seq: number; at: number; payload: string } | undefined;
  return r ? { seq: r.seq, at: r.at, payload: parsed(r.payload) } : undefined;
}

export type ClaimedRun = { seq: number; at: number; account: string | null; route: string | null };

/** The runs claimed after event `seq` that are still in progress, oldest first, each with the connection and
 *  configuration it started on: as its claim names them, else as its workers row does (null when neither says). */
export function runsClaimedSince(db: Db, seq: number): ClaimedRun[] {
  return stmt(
    db,
    `SELECT e.seq, e.at,
       COALESCE(json_extract(e.payload, '$.account'), (SELECT ${WORKER_ACCOUNT_SQL} FROM workers w WHERE w.ticket = e.ticket AND w.epoch = json_extract(e.payload, '$.epoch'))) AS account,
       COALESCE(json_extract(e.payload, '$.route'), (SELECT w.route FROM workers w WHERE w.ticket = e.ticket AND w.epoch = json_extract(e.payload, '$.epoch'))) AS route
     FROM events e JOIN tickets t ON t.id = e.ticket
     WHERE e.kind = 'claimed' AND e.seq > ? AND t.status = 'in_progress' AND t.claimed_by IS NOT NULL AND t.claim_epoch = json_extract(e.payload, '$.epoch')
     ORDER BY e.seq`,
  ).all(seq) as ClaimedRun[];
}

/** The seq of the last `radar resume` (workers_resumed), or null. */
export function lastResumedSeq(db: Db): number | null {
  return (stmt(db, "SELECT MAX(seq) AS seq FROM events WHERE kind = 'workers_resumed'").get() as { seq: number | null }).seq;
}

/** The seq of the last limit_lifted for this connection, or null. One that names a model lifts only that model's hold:
 *  it counts when `model` is that model, never for the connection's own hold. */
export function lastLimitLiftedSeq(db: Db, account: string, model?: string | null): number | null {
  return (
    stmt(
      db,
      "SELECT MAX(seq) AS seq FROM events WHERE kind = 'limit_lifted' AND json_extract(payload, '$.account') = ? AND (json_extract(payload, '$.model') IS NULL OR json_extract(payload, '$.model') = ?)",
    ).get(account, model ?? null) as {
      seq: number | null;
    }
  ).seq;
}

/** The newest workers_held on this connection (on its `model` alone, when given): its seq and payload, or undefined. */
export function lastHeldOn(db: Db, account: string, model?: string | null): { seq: number; payload: Payload } | undefined {
  const r = stmt(
    db,
    `SELECT seq, payload FROM events WHERE kind = 'workers_held' AND ${ACCOUNT_SQL} = ? AND COALESCE(json_extract(payload, '$.model'), '') = ? ORDER BY seq DESC LIMIT 1`,
  ).get(account, model ?? "") as { seq: number; payload: string } | undefined;
  return r ? { seq: r.seq, payload: parsed(r.payload) } : undefined;
}

/** The connections with an agent exit since `since` (ms). */
export function exitAccountsSince(db: Db, since: number): string[] {
  return (
    stmt(db, `SELECT DISTINCT ${ACCOUNT_SQL} AS account FROM events WHERE kind = 'agent_exit' AND at >= ?`).all(since) as {
      account: string;
    }[]
  ).map((r) => r.account);
}

/** The routes of the agent exits on `account` since `since` (ms) whose payload says why. */
export function exitRoutesSince(db: Db, account: string, since: number): { route: string; why: string }[] {
  return stmt(
    db,
    `SELECT DISTINCT json_extract(payload, '$.route') AS route, json_extract(payload, '$.why') AS why FROM events
     WHERE kind = 'agent_exit' AND at >= ? AND ${ACCOUNT_SQL} = ? AND json_extract(payload, '$.route') IS NOT NULL AND json_extract(payload, '$.why') IS NOT NULL`,
  ).all(since, account) as { route: string; why: string }[];
}

/** The newest `limit` agent exits after event `seq` (on this connection, and on its `model` alone, when given), newest
 *  first, payloads parsed. */
export function agentExitsSince(
  db: Db,
  seq: number,
  limit: number,
  account?: string,
  model?: string | null,
): { seq: number; at: number; payload: Payload }[] {
  const rows =
    account === undefined
      ? stmt(db, "SELECT seq, at, payload FROM events WHERE kind = 'agent_exit' AND seq > ? ORDER BY seq DESC LIMIT ?").all(seq, limit)
      : model
        ? stmt(
            db,
            `SELECT seq, at, payload FROM events WHERE kind = 'agent_exit' AND seq > ? AND ${ACCOUNT_SQL} = ? AND ${ON_MODEL} ORDER BY seq DESC LIMIT ?`,
          ).all(seq, account, ...onModel(account, model), limit)
        : stmt(
            db,
            `SELECT seq, at, payload FROM events WHERE kind = 'agent_exit' AND seq > ? AND ${ACCOUNT_SQL} = ? ORDER BY seq DESC LIMIT ?`,
          ).all(seq, account, limit);
  return (rows as { seq: number; at: number; payload: string }[]).map((r) => ({ seq: r.seq, at: r.at, payload: parsed(r.payload) }));
}

/** Whether the lead already heard that this spending cap window was reached. */
export function budgetReachedNoted(db: Db, key: string): boolean {
  return stmt(db, "SELECT 1 FROM events WHERE kind = 'budget_reached' AND json_extract(payload, '$.key') = ?").get(key) !== undefined;
}

// ------------------------------------------------------------------------------------------------- what runs where

/** How many running workers count against this connection. */
export function runsOnAccount(db: Db, account: string): number {
  return (
    stmt(
      db,
      `SELECT COUNT(*) AS n FROM workers w JOIN tickets t ON t.id = w.ticket AND t.claim_epoch = w.epoch WHERE t.status = 'in_progress' AND t.claimed_by IS NOT NULL AND ${WORKER_ACCOUNT_SQL} = ?`,
    ).get(account) as { n: number }
  ).n;
}

/** Tickets running on a worker machine (not this one). */
export function runningAway(db: Db): string[] {
  return (
    stmt(
      db,
      "SELECT w.ticket FROM workers w JOIN tickets t ON t.id = w.ticket AND t.claim_epoch = w.epoch WHERE t.status = 'in_progress' AND t.claimed_by IS NOT NULL AND COALESCE(w.machine, 'local') != 'local'",
    ).all() as { ticket: string }[]
  ).map((r) => r.ticket);
}

export const Claim = Type.Object({ id: Type.String(), claim_epoch: Type.Integer() });
export type Claim = Static<typeof Claim>;

/** Every ticket in progress, with its claim's epoch. */
export function inProgressClaims(db: Db): Claim[] {
  return stmt(db, "SELECT id, claim_epoch FROM tickets WHERE status = 'in_progress' AND claimed_by IS NOT NULL").all() as Claim[];
}

export const LiveRun = Type.Object({
  ticket: Type.String(),
  epoch: Type.Integer(),
  at: Type.Integer(),
  context: Type.Integer(),
  requests: Type.Integer(),
  tokens: Type.Integer(),
  model: Nullable(Type.String()),
});
export type LiveRun = Static<typeof LiveRun>;

/** The live-context rows of runs still running (a row left behind for an older epoch is ignored). */
export function liveRuns(db: Db): LiveRun[] {
  return stmt(
    db,
    `SELECT l.ticket, l.epoch, l.at, l.context, l.requests, l.tokens, l.model FROM live_context l
      JOIN tickets t ON t.id = l.ticket AND t.claim_epoch = l.epoch AND t.status = 'in_progress' AND t.claimed_by IS NOT NULL`,
  ).all() as LiveRun[];
}

// ------------------------------------------------------------------------------------------------- the clock

export const DueCommitment = Type.Object({
  id: Type.String(),
  text: Type.String(),
  owner: Type.String(),
  mine: Type.Integer(),
  due_at: Type.Integer(),
});
export type DueCommitment = Static<typeof DueCommitment>;

/** Open commitments due by `before`. */
export function commitmentsDue(db: Db, before: number): DueCommitment[] {
  return stmt(db, "SELECT id, text, owner, mine, due_at FROM commitments WHERE status = 'open' AND due_at IS NOT NULL AND due_at <= ?").all(
    before,
  ) as DueCommitment[];
}

/** Active notes whose review date has come. */
export function notesToReview(db: Db, now: number): { id: string; title: string; review_by: number }[] {
  return stmt(db, "SELECT id, title, review_by FROM notes WHERE review_by IS NOT NULL AND review_by <= ? AND status = 'active'").all(
    now,
  ) as { id: string; title: string; review_by: number }[];
}

/** Whether this due item was already announced (a time_due event with the same ref, phase and time). */
export function timeDueAnnounced(db: Db, ref: string, phase: string, at: number): boolean {
  return (
    stmt(
      db,
      "SELECT 1 FROM events WHERE kind = 'time_due' AND json_extract(payload, '$.ref') = ? AND json_extract(payload, '$.phase') = ? AND json_extract(payload, '$.at') = ?",
    ).get(ref, phase, at) !== undefined
  );
}

// ------------------------------------------------------------------------------------------------- plans (small models)

export type PlanRow = { id: string; handoff: string | null; updated_at: number };

/** The newest done planner ticket labelled `label` (`ticket:<id>`). */
export function latestPlan(db: Db, label: string): PlanRow | undefined {
  return stmt(
    db,
    "SELECT id, handoff, updated_at FROM tickets WHERE status = 'done' AND stage = 'plan' AND EXISTS (SELECT 1 FROM json_each(labels) WHERE value = ?) ORDER BY updated_at DESC LIMIT 1",
  ).get(label) as PlanRow | undefined;
}

/** The newest planner ticket labelled `label` that closed with outcome propose. */
export function refusedPlan(db: Db, label: string): PlanRow | undefined {
  return stmt(
    db,
    "SELECT id, handoff, updated_at FROM tickets WHERE stage = 'plan' AND outcome = 'propose' AND status IN ('done','review','backlog') AND EXISTS (SELECT 1 FROM json_each(labels) WHERE value = ?) ORDER BY updated_at DESC LIMIT 1",
  ).get(label) as PlanRow | undefined;
}

/** Whether an open planner ticket is labelled `label`. */
export function openPlan(db: Db, label: string): boolean {
  return (
    stmt(
      db,
      "SELECT 1 FROM tickets WHERE stage = 'plan' AND status NOT IN ('done','cancelled') AND EXISTS (SELECT 1 FROM json_each(labels) WHERE value = ?)",
    ).get(label) !== undefined
  );
}

// ------------------------------------------------------------------------------------------------- a run's events

/** Whether the run handed back (a handback_pending event for this epoch). */
export function handedBack(db: Db, ticket: string, epoch: number): boolean {
  return (
    stmt(db, "SELECT 1 FROM events WHERE kind = 'handback_pending' AND ticket = ? AND json_extract(payload, '$.epoch') = ?").get(
      ticket,
      epoch,
    ) !== undefined
  );
}

/** The run's newest handback_pending payload, parsed. */
export function lastHandback(db: Db, ticket: string, epoch: number): Payload | undefined {
  const r = stmt(
    db,
    "SELECT payload FROM events WHERE kind = 'handback_pending' AND ticket = ? AND json_extract(payload, '$.epoch') = ? ORDER BY seq DESC LIMIT 1",
  ).get(ticket, epoch) as { payload: string } | undefined;
  return r ? parsed(r.payload) : undefined;
}

/** When the run first handed back (its first handback_pending), or undefined. */
export function handbackAt(db: Db, ticket: string, epoch: number): number | undefined {
  return (
    (
      stmt(
        db,
        "SELECT MIN(at) AS at FROM events WHERE kind = 'handback_pending' AND ticket = ? AND json_extract(payload, '$.epoch') = ?",
      ).get(ticket, epoch) as { at: number | null }
    ).at ?? undefined
  );
}

/** The ticket's newest slot_released payload, parsed. */
export function lastSlotRelease(db: Db, ticket: string): Payload | undefined {
  const r = stmt(db, "SELECT payload FROM events WHERE kind = 'slot_released' AND ticket = ? ORDER BY seq DESC LIMIT 1").get(ticket) as
    | { payload: string }
    | undefined;
  return r ? parsed(r.payload) : undefined;
}

/** When the newest stop was asked of the run, or undefined. */
export function lastStopAskedAt(db: Db, ticket: string, epoch: number): number | undefined {
  return (
    stmt(
      db,
      "SELECT at FROM events WHERE kind = 'stop_requested' AND ticket = ? AND json_extract(payload, '$.epoch') = ? ORDER BY seq DESC LIMIT 1",
    ).get(ticket, epoch) as { at: number } | undefined
  )?.at;
}

/** The newest stop asked of the run: who asked, and its payload parsed. */
export function lastStopRequest(db: Db, ticket: string, epoch: number): { actor: string; payload: Payload } | undefined {
  const r = stmt(
    db,
    "SELECT actor, payload FROM events WHERE kind = 'stop_requested' AND ticket = ? AND json_extract(payload, '$.epoch') = ? ORDER BY seq DESC LIMIT 1",
  ).get(ticket, epoch) as { actor: string; payload: string } | undefined;
  return r ? { actor: r.actor, payload: parsed(r.payload) } : undefined;
}

/** Who released the run's claim, or undefined. */
export function releasedBy(db: Db, ticket: string, epoch: number): string | undefined {
  return (
    stmt(
      db,
      "SELECT actor FROM events WHERE kind = 'released' AND ticket = ? AND json_extract(payload, '$.epoch') = ? ORDER BY seq DESC LIMIT 1",
    ).get(ticket, epoch) as { actor: string } | undefined
  )?.actor;
}

/** The run's newest stuck event that stopped it, its payload parsed. */
export function lastStuckStop(db: Db, ticket: string, epoch: number): Payload | undefined {
  const r = stmt(
    db,
    "SELECT payload FROM events WHERE kind = 'stuck' AND ticket = ? AND json_extract(payload, '$.epoch') = ? AND json_extract(payload, '$.action') = 'stop' ORDER BY seq DESC LIMIT 1",
  ).get(ticket, epoch) as { payload: string } | undefined;
  return r ? parsed(r.payload) : undefined;
}

/** How many stuck events the run has had. */
export function stuckCount(db: Db, ticket: string, epoch: number): number {
  return (
    stmt(db, "SELECT COUNT(*) AS n FROM events WHERE kind = 'stuck' AND ticket = ? AND json_extract(payload, '$.epoch') = ?").get(
      ticket,
      epoch,
    ) as { n: number }
  ).n;
}

/** How many `kind` events the ticket has. */
export function eventCount(db: Db, kind: string, ticket: string): number {
  return (stmt(db, "SELECT COUNT(*) AS n FROM events WHERE kind = ? AND ticket = ?").get(kind, ticket) as { n: number }).n;
}

// ------------------------------------------------------------------------------------------------- driving (drive.ts)

export const OpenTicket = Type.Object({
  id: Type.String(),
  title: Type.String(),
  type: Type.String(),
  labels: Type.Array(Type.String()),
  base: Nullable(Type.String()),
  repo: Nullable(Type.String()),
  stream: Nullable(Type.String()),
  status: Type.String(),
  claimed_by: Nullable(Type.String()),
  created_by: Type.String(),
  backlog_why: Nullable(Type.String()),
  last_error: Nullable(Type.String()),
  assignee: Nullable(Type.String()),
  outcome: Nullable(Type.String()),
});
export type OpenTicket = Static<typeof OpenTicket>;

/** Every open ticket, labels parsed. */
export function openTickets(db: Db): OpenTicket[] {
  return (
    stmt(
      db,
      "SELECT id, title, type, labels, base, repo, stream, status, claimed_by, created_by, backlog_why, last_error, assignee, outcome FROM tickets WHERE status NOT IN ('done','cancelled')",
    ).all() as (Omit<OpenTicket, "labels"> & { labels: string })[]
  ).map((r) => ({ ...r, labels: JSON.parse(r.labels) as string[] }));
}

export type ClosedTicket = { id: string; title: string; labels: string[]; base: string | null; repo: string | null; stream: string | null };

/** Tickets closed (done or cancelled) since `since`, labels parsed. */
export function closedSince(db: Db, since: number): ClosedTicket[] {
  return (
    stmt(db, "SELECT id, title, labels, base, repo, stream FROM tickets WHERE status IN ('done','cancelled') AND updated_at > ?").all(
      since,
    ) as (Omit<ClosedTicket, "labels"> & { labels: string })[]
  ).map((r) => ({ ...r, labels: JSON.parse(r.labels) as string[] }));
}

/** When the event log began, or null. */
export function firstEventAt(db: Db): number | null {
  return (stmt(db, "SELECT MIN(at) AS at FROM events").get() as { at: number | null }).at;
}

/** When any of these tickets last had an event, or null. */
export function lastEventAtOf(db: Db, ids: string[]): number | null {
  return (
    stmt(db, `SELECT MAX(at) AS at FROM events WHERE ticket IN (${ids.map(() => "?").join(",")})`).get(...ids) as { at: number | null }
  ).at;
}

/** When the stream was last created, changed, held or resumed, or null. */
export function streamLifeAt(db: Db, name: string): number | null {
  return (
    stmt(
      db,
      "SELECT MAX(at) AS at FROM events WHERE kind IN ('stream_created','stream_changed','stream_held','stream_resumed') AND json_extract(payload, '$.name') = ?",
    ).get(name) as { at: number | null }
  ).at;
}

/** The newest `kind` event whose payload's `field` is `value`, payload parsed. */
export function lastEventWith(
  db: Db,
  kind: string,
  field: string,
  value: string,
): { seq: number; at: number; payload: Payload } | undefined {
  const r = stmt(
    db,
    `SELECT seq, at, payload FROM events WHERE kind = ? AND json_extract(payload, '$.${field}') = ? ORDER BY seq DESC LIMIT 1`,
  ).get(kind, value) as { seq: number; at: number; payload: string } | undefined;
  return r ? { seq: r.seq, at: r.at, payload: parsed(r.payload) } : undefined;
}

export type Blocker = { id: string; title: string; status: string; assignee: string | null; created_at: number };

/** Tickets that block something and may be stuck: in backlog or review, or waiting on the person's answer. */
export function stuckBlockers(db: Db): Blocker[] {
  return stmt(
    db,
    `SELECT DISTINCT b.id, b.title, b.status, b.assignee, b.created_at FROM tickets b JOIN relations r ON r.src = b.id AND r.kind = 'blocks'
     WHERE b.status IN ('backlog', 'review') OR EXISTS (SELECT 1 FROM asks a WHERE a.ticket = b.id AND a.status = 'open' AND a.for_whom = 'person')`,
  ).all() as Blocker[];
}

/** When the ticket last entered `status` (a status change or release to it, or created in it). */
export function enteredStatusAt(db: Db, ticket: string, status: string): number | undefined {
  return (
    stmt(
      db,
      `SELECT at FROM events WHERE ticket = ? AND ((kind IN ('status', 'released') AND json_extract(payload, '$.to') = ?) OR (kind = 'created' AND json_extract(payload, '$.status') = ?)) ORDER BY seq DESC LIMIT 1`,
    ).get(ticket, status, status) as { at: number } | undefined
  )?.at;
}

/** When the ticket last went to backlog (a status change or release to it, or created there). */
export function enteredBacklogAt(db: Db, ticket: string): number | undefined {
  return (
    stmt(
      db,
      "SELECT at FROM events WHERE ticket = ? AND ((kind IN ('status', 'released') AND json_extract(payload, '$.to') = 'backlog') OR (kind = 'created' AND json_extract(payload, '$.status') = 'backlog')) ORDER BY seq DESC LIMIT 1",
    ).get(ticket) as { at: number } | undefined
  )?.at;
}

/** The ticket's oldest open ask for the person. */
export function oldestPersonAsk(db: Db, ticket: string): { id: string; created_at: number } | undefined {
  return stmt(
    db,
    "SELECT id, created_at FROM asks WHERE ticket = ? AND status = 'open' AND for_whom = 'person' ORDER BY created_at LIMIT 1",
  ).get(ticket) as { id: string; created_at: number } | undefined;
}

/** Todo tickets downstream of `id` along blocks edges, however far, through open tickets only: a done or cancelled
 *  ticket blocks nothing, so what hangs off it isn't held up by `id`. */
export function todoDownstream(db: Db, id: string): string[] {
  return (
    stmt(
      db,
      `WITH RECURSIVE down(id) AS (
         SELECT r.dst FROM relations r JOIN tickets t ON t.id = r.dst
           WHERE r.src = ? AND r.kind = 'blocks' AND t.status NOT IN ('done','cancelled')
         UNION
         SELECT r.dst FROM relations r JOIN down d ON r.src = d.id JOIN tickets t ON t.id = r.dst
           WHERE r.kind = 'blocks' AND t.status NOT IN ('done','cancelled'))
       SELECT t.id FROM down JOIN tickets t ON t.id = down.id WHERE t.status = 'todo'`,
    ).all(id) as { id: string }[]
  ).map((r) => r.id);
}

/** Whether an open ticket blocks `id`. */
export function hasOpenBlocker(db: Db, id: string): boolean {
  return (
    stmt(
      db,
      "SELECT 1 FROM relations r JOIN tickets b ON b.id = r.src WHERE r.dst = ? AND r.kind = 'blocks' AND b.status NOT IN ('done','cancelled')",
    ).get(id) !== undefined
  );
}

/** Whether a parked_planned event since `since` named this ticket. */
export function parkedPlannedSince(db: Db, ticket: string, since: number): boolean {
  return (
    stmt(
      db,
      "SELECT 1 FROM events e, json_each(e.payload, '$.tickets') j WHERE e.kind = 'parked_planned' AND j.value = ? AND e.at >= ?",
    ).get(ticket, since) !== undefined
  );
}

/** Whether the lead already heard that this stream's hold (held since `since`) is overdue. */
export function holdOverdueNoted(db: Db, stream: string, since: number): boolean {
  return (
    stmt(
      db,
      "SELECT 1 FROM events WHERE kind = 'stream_hold_overdue' AND json_extract(payload, '$.stream') = ? AND json_extract(payload, '$.since') = ?",
    ).get(stream, since) !== undefined
  );
}

/** Whether the person declined a batch holding this ticket after event `seq`. */
export function batchDeclinedSince(db: Db, ticket: string, seq: number): boolean {
  return stmt(db, "SELECT 1 FROM events WHERE kind = 'batch_declined' AND ticket = ? AND seq > ?").get(ticket, seq) !== undefined;
}

/** The newest config_updated event that changed setting `key`: when, by whom, and its [from, to]. */
export function lastSettingChange(db: Db, key: string): { at: number; actor: string; change: [unknown, unknown] } | undefined {
  const r = stmt(
    db,
    `SELECT at, actor, json_extract(payload, '$.changes.' || ?) AS change FROM events
     WHERE kind = 'config_updated' AND json_extract(payload, '$.changes.' || ?) IS NOT NULL ORDER BY seq DESC LIMIT 1`,
  ).get(key, key) as { at: number; actor: string; change: string } | undefined;
  return r ? { at: r.at, actor: r.actor, change: JSON.parse(r.change) as [unknown, unknown] } : undefined;
}
