// Queries the invariants (src/invariants/invariants.ts) run on the event log and the tables. What counts as a violation,
// and its message, stay with the invariant.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { ACCOUNT_SQL, WORKER_ACCOUNT_SQL } from "../sql.ts";
import { Nullable } from "../table.ts";

/** The connection a claim's run counts against: as the claim names it, else as its workers row does; null when neither
 *  says (a start that failed before its agent launched, from before claims named theirs). */
const CLAIM_ACCOUNT = `COALESCE(json_extract(events.payload, '$.account'), (SELECT ${WORKER_ACCOUNT_SQL} FROM workers w WHERE w.ticket = events.ticket AND w.epoch = json_extract(events.payload, '$.epoch')))`;
/** The configuration a claim's run started on, the same way. */
const CLAIM_ROUTE = `COALESCE(json_extract(events.payload, '$.route'), (SELECT w.route FROM workers w WHERE w.ticket = events.ticket AND w.epoch = json_extract(events.payload, '$.epoch')))`;
const EXIT_ACCOUNT = ACCOUNT_SQL;

/** When `module` came into this database: when the first of its named migrations ran (`<module>/<name>` in
 *  `schema_migrations`), or null when it has none. */
export const moduleArrived = (db: Db, module: string): number | null =>
  (
    stmt(db, "SELECT MIN(at) AS at FROM schema_migrations WHERE substr(name, 1, length(?) + 1) = ? || '/'").get(module, module) as {
      at: number | null;
    }
  ).at;

export const InvariantEvent = Type.Object({
  seq: Type.Integer(),
  at: Type.Integer(),
  actor: Type.String(),
  kind: Type.String(),
  ticket: Nullable(Type.String()),
  payload: Type.String(),
  p: Type.Record(Type.String(), Type.Unknown()),
});
export type InvariantEvent = Static<typeof InvariantEvent>;

/** Events of these kinds since `since` (epoch ms), in order, each with its payload parsed (`p`). */
export const eventsOfKinds = (db: Db, kinds: string[], since = 0): InvariantEvent[] =>
  (
    stmt(
      db,
      `SELECT seq, at, actor, kind, ticket, payload FROM events WHERE kind IN (${kinds.map(() => "?").join(",")}) AND at >= ? ORDER BY seq`,
    ).all(...kinds, since) as { seq: number; at: number; actor: string; kind: string; ticket: string | null; payload: string }[]
  ).map((r) => ({ ...r, p: JSON.parse(r.payload) as Record<string, unknown> }));

/** The seqs of a PR's step-backs. */
export const stepbackSeqs = (db: Db, pr: string): number[] =>
  (stmt(db, "SELECT seq FROM events WHERE kind = 'pr_stepback' AND json_extract(payload, '$.pr') = ?").all(pr) as { seq: number }[]).map(
    (r) => r.seq,
  );

/** The seqs where a PR started waiting only on people or the merge queue (`pr_waiting`). */
export const waitingSeqs = (db: Db, pr: string): number[] =>
  (stmt(db, "SELECT seq FROM events WHERE kind = 'pr_waiting' AND json_extract(payload, '$.pr') = ?").all(pr) as { seq: number }[]).map(
    (r) => r.seq,
  );

/** The seqs where a PR's step-back tickets were decided or cancelled. */
export const stepbackDecidedSeqs = (db: Db, pr: string): number[] =>
  (
    stmt(
      db,
      `SELECT e.seq FROM events e JOIN tickets t ON t.id = e.ticket WHERE t.stage = 'stepback' AND t.labels LIKE ?
       AND (e.kind = 'proposal_decided' OR (e.kind IN ('status', 'released') AND json_extract(e.payload, '$.to') = 'cancelled'))`,
    ).all(`%"pr:${pr}"%`) as { seq: number }[]
  ).map((r) => r.seq);

/** The ticket's last release with seq in [from, before), its payload parsed. */
export function lastReleaseBetween(
  db: Db,
  ticket: string | null,
  before: number,
  from: number,
): { payload: Record<string, unknown> } | undefined {
  const r = stmt(
    db,
    "SELECT payload FROM events WHERE kind = 'released' AND ticket = ? AND seq < ? AND seq >= ? ORDER BY seq DESC LIMIT 1",
  ).get(ticket, before, from) as { payload: string } | undefined;
  return r ? { payload: JSON.parse(r.payload) as Record<string, unknown> } : undefined;
}

/** Rounds of a PR between two seqs that the follower ran (neither marked by hand nor queued by someone). */
export const followerRoundsBetween = (db: Db, pr: string, after: number, before: number): number =>
  (
    stmt(
      db,
      `SELECT COUNT(*) AS n FROM events r WHERE r.kind = 'pr_round' AND json_extract(r.payload, '$.pr') = ? AND r.seq > ? AND r.seq < ?
             AND json_extract(r.payload, '$.hand') IS NULL
             AND (SELECT json_extract(q.payload, '$.by') FROM events q WHERE q.kind = 'pr_round_queued' AND q.ticket = r.ticket AND q.seq < r.seq ORDER BY q.seq DESC LIMIT 1) IS NULL`,
    ).get(pr, after, before) as { n: number }
  ).n;

/** Step-back tickets still open, grouped by labels, where more than one shares them. */
export const duplicateOpenStepbacks = (db: Db) =>
  stmt(
    db,
    "SELECT labels, COUNT(*) AS n, GROUP_CONCAT(id) AS ids, MAX(created_at) AS at FROM tickets WHERE stage = 'stepback' AND status IN ('backlog','todo','in_progress','review') GROUP BY labels HAVING n > 1",
  ).all() as { labels: string; n: number; ids: string; at: number }[];

/** The first seq after `after` where a hold on `account` (on its `model` alone, when given) ended: radar resume, or a
 *  limit lifted for it (one that names another model doesn't end it, nor one that names a model a connection's hold). */
export const firstHoldEnd = (db: Db, account: string, after: number, model: string | null = null): number | null =>
  (
    stmt(
      db,
      `SELECT MIN(seq) AS s FROM events WHERE (kind = 'workers_resumed' OR (kind = 'limit_lifted' AND json_extract(payload, '$.account') = ?
         AND (json_extract(payload, '$.model') IS NULL OR json_extract(payload, '$.model') = ?))) AND seq > ?`,
    ).get(account, model, after) as { s: number | null }
  ).s;

/** A conductor's claim, with the configuration its run started on (null when nothing says). */
export type Start = { seq: number; at: number; ticket: string; epoch: number; route: string | null };

/** The conductor's claims on `account` with seq in (after, before) made before `beforeAt`. */
export const claimsDuringHold = (db: Db, after: number, before: number, beforeAt: number, account: string) =>
  stmt(
    db,
    `SELECT seq, at, ticket, json_extract(payload, '$.epoch') AS epoch, ${CLAIM_ROUTE} AS route FROM events
     WHERE kind = 'claimed' AND actor = 'conductor' AND seq > ? AND seq < ? AND at < ? AND ${CLAIM_ACCOUNT} = ? ORDER BY seq`,
  ).all(after, before, beforeAt, account) as Start[];

/** The first seq after `after` where a hold on `account` (or its `model`) ended, or another on it began: one on the
 *  connection, or on the same model. */
export const firstHoldChange = (db: Db, account: string, after: number, model: string | null = null): number | null =>
  (
    stmt(
      db,
      `SELECT MIN(seq) AS s FROM events WHERE (kind = 'workers_resumed'
         OR (kind = 'limit_lifted' AND json_extract(payload, '$.account') = ? AND (json_extract(payload, '$.model') IS NULL OR json_extract(payload, '$.model') = ?))
         OR (kind = 'workers_held' AND ${ACCOUNT_SQL} = ? AND (json_extract(payload, '$.model') IS NULL OR json_extract(payload, '$.model') = ?))) AND seq > ?`,
    ).get(account, model, account, model, after) as { s: number | null }
  ).s;

/** The conductor's claims on `account` at or after `at`, before seq `before`, oldest first. */
export const claimsAfterHold = (db: Db, at: number, before: number, account: string) =>
  stmt(
    db,
    `SELECT seq, at, ticket, json_extract(payload, '$.epoch') AS epoch, ${CLAIM_ROUTE} AS route FROM events
     WHERE kind = 'claimed' AND actor = 'conductor' AND at >= ? AND seq < ? AND ${CLAIM_ACCOUNT} = ? ORDER BY seq`,
  ).all(at, before, account) as Start[];

/** How a run ended: its claim's first release or agent exit after seq `after` (payload as stored), or undefined while
 *  it goes on. */
export const runEnd = (db: Db, ticket: string, epoch: number, after: number) =>
  stmt(
    db,
    `SELECT seq, at, kind, payload FROM events WHERE ticket = ? AND seq > ? AND (kind = 'agent_exit' OR (kind = 'released' AND json_extract(payload, '$.epoch') = ?))
     ORDER BY seq LIMIT 1`,
  ).get(ticket, after, epoch) as { seq: number; at: number; kind: string; payload: string } | undefined;

/** The agent exits on `account` at or after `at` and after seq `after`, oldest first (at most 50), payloads as stored. */
export const exitsAfter = (db: Db, at: number, after: number, account: string) =>
  stmt(
    db,
    `SELECT seq, at, ticket, payload FROM events WHERE kind = 'agent_exit' AND at >= ? AND seq > ? AND ${EXIT_ACCOUNT} = ? ORDER BY seq LIMIT 50`,
  ).all(at, after, account) as { seq: number; at: number; ticket: string | null; payload: string }[];

/** `repo:branch` for a ticket with a branch, else undefined. */
export const ticketBranchKey = (db: Db, id: string) =>
  (stmt(db, "SELECT repo || ':' || branch AS b FROM tickets WHERE id = ? AND branch IS NOT NULL").get(id) as { b: string } | undefined)?.b;

/** The ticket's next agent exit or claim after seq `after`. */
export const nextExitOrClaim = (db: Db, ticket: string, after: number) =>
  stmt(db, "SELECT kind, at FROM events WHERE ticket = ? AND seq > ? AND kind IN ('agent_exit', 'claimed') ORDER BY seq LIMIT 1").get(
    ticket,
    after,
  ) as { kind: string; at: number } | undefined;

export const UsageVsLedger = Type.Object({
  seq: Type.Integer(),
  at: Type.Integer(),
  ticket: Nullable(Type.String()),
  role: Type.String(),
  session: Type.String(),
  total: Type.Integer(),
  ledger: Type.Integer(),
});
export type UsageVsLedger = Static<typeof UsageVsLedger>;

/** Runs on these harnesses since `since` that have a session: the run's token total and what the harness's own report
 *  put in the ledger for it (a summary row, standing in for a missing report, doesn't count). */
export const usageVsLedger = (db: Db, harnesses: string[], since: number) =>
  stmt(
    db,
    `SELECT u.id AS seq, u.at, u.ticket, u.role, u.session, u.input + u.output + u.cache_read + u.cache_write AS total,
           COALESCE((SELECT SUM(r.input + r.output + r.cache_read + r.cache_write) FROM requests r WHERE r.session = u.session AND r.grain != 'summary'), 0) AS ledger
         FROM usage u WHERE u.harness IN (${harnesses.map(() => "?").join(",")}) AND u.session IS NOT NULL AND u.at >= ?`,
  ).all(...harnesses, since) as UsageVsLedger[];

/** The ticket's asks asked by `at` that were still open then (open now, or answered after it). */
export const asksOpenAt = (db: Db, ticket: string, at: number): number =>
  (
    stmt(db, "SELECT COUNT(*) AS n FROM asks WHERE ticket = ? AND created_at <= ? AND (status = 'open' OR answered_at > ?)").get(
      ticket,
      at,
      at,
    ) as {
      n: number;
    }
  ).n;

const MOVES = "kind IN ('status', 'released') AND ticket = ?";

/** The ticket's last status move or release before seq `before`, its payload as stored. */
export const lastMoveBefore = (db: Db, ticket: string, before: number) =>
  stmt(db, `SELECT seq, actor, payload FROM events WHERE ${MOVES} AND seq < ? ORDER BY seq DESC LIMIT 1`).get(ticket, before) as
    | { seq: number; actor: string; payload: string }
    | undefined;

/** Whether `actor` asked something on the ticket with seq in [from, to]. */
export const askedBetween = (db: Db, ticket: string, actor: string, from: number, to: number) =>
  stmt(db, "SELECT 1 FROM events WHERE kind = 'asked' AND ticket = ? AND actor = ? AND seq BETWEEN ? AND ?").get(
    ticket,
    actor,
    from,
    to,
  ) !== undefined;

/** The ticket's first status move or release after seq `after`. */
export const nextMoveAfter = (db: Db, ticket: string, after: number) =>
  stmt(db, `SELECT at FROM events WHERE ${MOVES} AND seq > ? ORDER BY seq LIMIT 1`).get(ticket, after) as { at: number } | undefined;

/** Who last put the ticket on the queue (created in todo, or moved to todo) before seq `before`. */
export const lastQueuedBefore = (db: Db, ticket: string, before: number) =>
  stmt(
    db,
    `SELECT seq, actor FROM events WHERE ticket = ? AND seq < ? AND ((kind = 'created' AND json_extract(payload, '$.status') = 'todo') OR (kind = 'status' AND json_extract(payload, '$.to') = 'todo')) ORDER BY seq DESC LIMIT 1`,
  ).get(ticket, before) as { seq: number; actor: string } | undefined;

/** Whether the person (not an agent, not the lead on their behalf) approved the ticket's batch between two seqs. */
export const personApprovedBetween = (db: Db, ticket: string, after: number, before: number) =>
  stmt(
    db,
    "SELECT 1 FROM events WHERE kind = 'batch_approved' AND ticket = ? AND seq > ? AND seq < ? AND actor NOT LIKE 'agent:%' AND actor NOT LIKE '% via lead'",
  ).get(ticket, after, before) !== undefined;

export const StreamTicket = Type.Object({
  id: Type.String(),
  title: Type.String(),
  labels: Type.Array(Type.String()),
  base: Nullable(Type.String()),
  repo: Nullable(Type.String()),
  stream: Nullable(Type.String()),
  status: Type.String(),
});
export type StreamTicket = Static<typeof StreamTicket>;

/** Open tickets and ones changed since `since`, with what streamOf needs (labels parsed). */
export const openOrRecentTickets = (db: Db, since: number): StreamTicket[] =>
  (
    stmt(
      db,
      "SELECT id, title, labels, base, repo, stream, status FROM tickets WHERE status NOT IN ('done','cancelled') OR updated_at > ?",
    ).all(since) as (Omit<StreamTicket, "labels"> & { labels: string })[]
  ).map((r) => ({ ...r, labels: JSON.parse(r.labels) as string[] }));

/** When the event log starts. */
export const firstEventAt = (db: Db): number | null => (stmt(db, "SELECT MIN(at) AS at FROM events").get() as { at: number | null }).at;

/** The latest event on any of these tickets. */
export const lastEventAtFor = (db: Db, ids: string[]): number | null =>
  (stmt(db, `SELECT MAX(at) AS at FROM events WHERE ticket IN (${ids.map(() => "?").join(",")})`).get(...ids) as { at: number | null }).at;

/** The last time a stream was created, changed, held or resumed. */
export const lastStreamChangeAt = (db: Db, name: string): number | null =>
  (
    stmt(
      db,
      "SELECT MAX(at) AS at FROM events WHERE kind IN ('stream_created','stream_changed','stream_held','stream_resumed') AND json_extract(payload, '$.name') = ?",
    ).get(name) as { at: number | null }
  ).at;

/** The last time a stream was reported starved. */
export const lastStarvedReport = (db: Db, stream: string) =>
  stmt(db, "SELECT at FROM events WHERE kind = 'stream_starved' AND json_extract(payload, '$.stream') = ? ORDER BY seq DESC LIMIT 1").get(
    stream,
  ) as { at: number } | undefined;

/** Whether this violation was already reported (an invariant_broken event) since `since`. */
export const invariantReported = (db: Db, since: number, invariant: string, what: string) =>
  stmt(
    db,
    "SELECT 1 FROM events WHERE kind = 'invariant_broken' AND at > ? AND json_extract(payload, '$.invariant') = ? AND json_extract(payload, '$.what') = ?",
  ).get(since, invariant, what) !== undefined;

/** What can show a connection usable again after event `afterSeq`, oldest first: a `limit_lifted` for it, a
 *  `radar resume` (every hold), or an agent exit on it (whose payload says whether the run got going). */
export const usableAgainAfter = (db: Db, account: string, afterSeq: number) =>
  (
    stmt(
      db,
      `SELECT seq, at, kind, payload FROM events WHERE seq > ? AND (
         (kind = 'limit_lifted' AND json_extract(payload, '$.account') = ?)
         OR kind = 'workers_resumed'
         OR (kind = 'agent_exit' AND ${EXIT_ACCOUNT} = ?)
       ) ORDER BY seq`,
    ).all(afterSeq, account, account) as { seq: number; at: number; kind: string; payload: string }[]
  ).map((r) => ({ ...r, p: JSON.parse(r.payload) as Record<string, unknown> }));

export const DayHarnessTokens = Type.Object({
  day: Type.String(),
  harness: Type.String(),
  at: Type.Integer(),
  runs: Type.Integer(),
  usage: Type.Integer(),
  ledger: Type.Integer(),
});
export type DayHarnessTokens = Static<typeof DayHarnessTokens>;

/** Per local day and harness, the runs since `since` with tokens: what their `usage` rows say and what the ledger holds
 *  for them (their session's requests, or the summary row standing for the run), each run on the day it ended. */
export const usageVsLedgerByDay = (db: Db, since: number) =>
  stmt(
    db,
    `SELECT strftime('%Y-%m-%d', u.at / 1000, 'unixepoch', 'localtime') AS day, u.harness, MIN(u.at) AS at, COUNT(*) AS runs,
            SUM(u.input + u.output + u.cache_read + u.cache_write) AS usage,
            SUM(COALESCE(CASE WHEN u.session IS NOT NULL
              THEN (SELECT SUM(r.input + r.output + r.cache_read + r.cache_write) FROM requests r WHERE r.session = u.session)
              ELSE (SELECT SUM(r.input + r.output + r.cache_read + r.cache_write) FROM requests r WHERE r.usage_id = u.id) END, 0)) AS ledger
     FROM usage u WHERE u.at >= ? AND u.input + u.output + u.cache_read + u.cache_write > 0
     GROUP BY 1, 2 ORDER BY 1, 2`,
  ).all(since) as DayHarnessTokens[];

export const LeadRowsWithoutNote = Type.Object({ session: Nullable(Type.String()), at: Type.Integer(), tokens: Type.Integer() });
export type LeadRowsWithoutNote = Static<typeof LeadRowsWithoutNote>;

/** Sessions with rows tagged kind 'lead' since `since` that no lead-session note names: Radar's own session is only
 *  what `radar lead` started. */
export const leadRowsWithoutNote = (db: Db, since: number) =>
  stmt(
    db,
    `SELECT session, MIN(at) AS at, SUM(input + output + cache_read + cache_write) AS tokens FROM requests
     WHERE kind = 'lead' AND at >= ? AND (session IS NULL OR session NOT IN
       (SELECT json_extract(note, '$.id') FROM job_runs WHERE job = 'lead-session' AND json_valid(note)))
     GROUP BY session ORDER BY at`,
  ).all(since) as LeadRowsWithoutNote[];

/** The lead-session notes written from `from` to `to` (epoch ms), as written. */
export const leadNotesBetween = (db: Db, from: number, to: number): string[] =>
  (
    stmt(db, "SELECT note FROM job_runs WHERE job = 'lead-session' AND at >= ? AND at <= ? ORDER BY at").all(from, to) as {
      note: string | null;
    }[]
  ).flatMap((r) => (r.note ? [r.note] : []));

/** Ended runs on this machine whose pane no recorded pane covers and that are still marked open (pane-has-live-owner). */
export const legacyOpenTabs = (db: Db) =>
  stmt(
    db,
    `SELECT ticket, epoch, ended_at, outcome FROM workers w WHERE ended_at IS NOT NULL AND tab_closed = 0 AND (tab_id IS NOT NULL OR pane_id IS NOT NULL)
       AND COALESCE(machine, 'local') = 'local'
       AND NOT EXISTS (SELECT 1 FROM herdr_panes p WHERE p.kind = 'worker' AND p.ticket = w.ticket AND p.epoch = w.epoch)`,
  ).all() as { ticket: string; epoch: number; ended_at: number; outcome: string | null }[];

/** Releases since `since` whose run's row was never ended (released-run-ends). */
export const releasedRunsOpen = (db: Db, since: number) =>
  stmt(
    db,
    `SELECT e.seq, e.at, e.actor, e.ticket, w.epoch FROM events e JOIN workers w ON w.ticket = e.ticket AND w.epoch = json_extract(e.payload, '$.epoch')
      WHERE e.kind = 'released' AND e.at >= ? AND w.ended_at IS NULL ORDER BY e.seq`,
  ).all(since) as { seq: number; at: number; actor: string; ticket: string; epoch: number }[];

/** Each invariant's latest recorded break (`invariant_broken`), by name (`?` for a break that names none). */
export const latestBreaks = (db: Db) =>
  stmt(
    db,
    "SELECT COALESCE(json_extract(payload, '$.invariant'), '?') AS invariant, MAX(at) AS at FROM events WHERE kind = 'invariant_broken' GROUP BY 1",
  ).all() as { invariant: string; at: number }[];

/** How far the person acknowledged each invariant's breaks: the furthest `through` of its `invariant_acknowledged`
 *  events (each covers the latest break when it was made, so the furthest is the latest). */
export const acknowledgedThrough = (db: Db) =>
  stmt(
    db,
    "SELECT json_extract(payload, '$.invariant') AS invariant, MAX(json_extract(payload, '$.through')) AS through FROM events WHERE kind = 'invariant_acknowledged' GROUP BY 1",
  ).all() as { invariant: string; through: number }[];

/** `pr_settled` events since `since` that repeat an earlier one for the same PR, head and words (ready-once-per-head).
 *  Events that name no head aren't compared. */
export const settledRepeats = (db: Db, since: number) =>
  stmt(
    db,
    `SELECT e.seq, e.at, json_extract(e.payload, '$.pr') AS pr, json_extract(e.payload, '$.head') AS head FROM events e
      WHERE e.kind = 'pr_settled' AND e.at >= ? AND json_extract(e.payload, '$.head') IS NOT NULL
        AND EXISTS (SELECT 1 FROM events o WHERE o.kind = 'pr_settled' AND o.seq < e.seq
          AND json_extract(o.payload, '$.pr') = json_extract(e.payload, '$.pr')
          AND json_extract(o.payload, '$.head') = json_extract(e.payload, '$.head')
          AND json_extract(o.payload, '$.waiting') = json_extract(e.payload, '$.waiting'))
      ORDER BY e.seq`,
  ).all(since) as { seq: number; at: number; pr: string; head: string }[];

/** Asks filed since `since` while an ask with the same question on the same ticket was still open (ask-not-repeated).
 *  An ask that replaced the open one (withdrawn as `superseded by <id>` in the same transaction) doesn't repeat it. */
export const repeatedAsks = (db: Db, since: number) =>
  stmt(
    db,
    `SELECT a.id, a.ticket, a.created_at AS at, o.id AS first FROM asks a JOIN asks o ON o.ticket = a.ticket AND o.id <> a.id
      AND o.question = a.question AND o.created_at <= a.created_at AND (o.answered_at IS NULL OR o.answered_at > a.created_at)
      AND NOT (o.status = 'withdrawn' AND o.answer = 'superseded by ' || a.id)
      WHERE a.ticket IS NOT NULL AND a.created_at >= ? AND (o.created_at < a.created_at OR o.id < a.id) ORDER BY a.created_at`,
  ).all(since) as { id: string; ticket: string; at: number; first: string }[];

/** Broken invariants since `since`, newest first (payload as stored). */
export function invariantsBrokenSince(db: Db, since: number): { at: number; payload: string }[] {
  return stmt(db, "SELECT at, payload FROM events WHERE kind = 'invariant_broken' AND at > ? ORDER BY seq DESC").all(since) as {
    at: number;
    payload: string;
  }[];
}

/** Whether an ask carrying context `ref` was in the person's inbox at `at`: filed by `at` plus `graceMs`, and not
 *  settled before `at`. */
export const askedWithRef = (db: Db, ref: string, at: number, graceMs: number): boolean =>
  stmt(
    db,
    `SELECT 1 FROM asks, json_each(asks.context) c
       WHERE c.value = ? AND asks.created_at <= ? AND (asks.answered_at IS NULL OR asks.answered_at >= ?) LIMIT 1`,
  ).get(ref, at + graceMs, at) !== undefined;

/** Whether someone changed how the ticket lands (`land`) after event `seq`. */
export const landChangedAfter = (db: Db, ticket: string, seq: number): boolean =>
  stmt(
    db,
    "SELECT 1 FROM events WHERE ticket = ? AND seq > ? AND kind = 'updated' AND json_extract(payload, '$.changes.land') IS NOT NULL LIMIT 1",
  ).get(ticket, seq) !== undefined;
