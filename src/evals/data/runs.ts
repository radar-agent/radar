// Queries the evals module (src/evals/) folds into its scorecard: each worker run with what it spent, and each ticket's
// signs of how its work went. Nothing is stored: the scorecard is read from the ledger and the event log when asked.
import type { Db } from "../../data/db.ts";
import { stmt } from "../../data/db.ts";

/** One worker run: its ticket, the configuration it ran on, how it ended and what it spent. */
export type ScoredRun = {
  ticket: string;
  epoch: number;
  route: string;
  /** The version of its role it ran as (an experiment's challenger), or null for the role as written. */
  variant: string | null;
  /** The role it ran as (its workers row), else its ticket's. */
  role: string | null;
  /** The stage it ran (src/tasks/stages.ts) and the workflow, name@version, that chose its role, when one did. */
  stage: string | null;
  workflow: string | null;
  repo: string | null;
  title: string;
  labels: string[];
  status: string;
  started_at: number;
  ended_at: number;
  outcome: string | null;
  /** Why the run failed, when it went back to the queue having spent an attempt (its `released` event's error). */
  error: string | null;
  /** 1 when it ended for a reason outside its model's work: a usage limit, a lost login, a checkout that couldn't be
   *  readied, a spending limit. A run past its time limit isn't one: that's the model's. */
  excused: number;
  tokens: number;
  cost_usd: number;
};

/** Runs on a recorded configuration that ended since `since`, oldest first. Tokens are the run's model requests; cost
 *  is the ledger's calls on its ticket while it ran, at list price. */
export function scoredRuns(db: Db, since: number): ScoredRun[] {
  const rows = stmt(
    db,
    `SELECT w.ticket, w.epoch, w.route, w.variant, COALESCE(w.role, t.role) AS role,
            COALESCE(w.stage, t.stage, CASE WHEN t.repo IS NULL THEN 'research' ELSE 'build' END) AS stage, w.workflow, t.repo, t.title, t.labels, t.status, w.started_at, w.ended_at, w.outcome,
            (SELECT json_extract(e.payload, '$.error') FROM events e
              WHERE e.kind = 'released' AND e.ticket = w.ticket AND json_extract(e.payload, '$.epoch') = w.epoch
              LIMIT 1) AS error,
            EXISTS (SELECT 1 FROM events e
              WHERE e.kind = 'released' AND e.ticket = w.ticket AND json_extract(e.payload, '$.epoch') = w.epoch
                AND json_extract(e.payload, '$.agentDown') AND NOT COALESCE(json_extract(e.payload, '$.overTime'), 0)) AS excused,
            COALESCE((SELECT SUM(r.input + r.cache_read + r.cache_write + r.output) FROM requests r
                      WHERE r.ticket = w.ticket AND r.epoch = w.epoch), 0) AS tokens,
            COALESCE((SELECT SUM(u.cost_usd) FROM usage u
                      WHERE u.ticket = w.ticket AND u.at >= w.started_at AND u.at <= w.ended_at), 0) AS cost_usd
       FROM workers w JOIN tickets t ON t.id = w.ticket
      WHERE w.route IS NOT NULL AND w.ended_at IS NOT NULL AND w.ended_at >= ?
      ORDER BY w.started_at`,
  ).all(since) as (Omit<ScoredRun, "labels"> & { labels: string })[];
  return rows.map((r) => ({ ...r, labels: JSON.parse(r.labels || "[]") as string[] }));
}

/** For each of these tickets, the issues the gate's reviewers found in its work (`reviewed` events), summed. */
export function reviewIssues(db: Db, tickets: string[]): Map<string, number> {
  if (!tickets.length) return new Map();
  const rows = stmt(
    db,
    `SELECT ticket, SUM(COALESCE(json_extract(payload, '$.issues'), 0)) AS n FROM events
      WHERE kind = 'reviewed' AND ticket IN (SELECT value FROM json_each(?)) GROUP BY ticket`,
  ).all(JSON.stringify(tickets)) as { ticket: string; n: number }[];
  return new Map(rows.map((r) => [r.ticket, r.n]));
}

/** For each of these tickets, how many times each of these event kinds happened to it. */
export function ticketEventCounts(db: Db, tickets: string[], kinds: string[]): Map<string, Record<string, number>> {
  const out = new Map<string, Record<string, number>>();
  if (!tickets.length || !kinds.length) return out;
  const rows = stmt(
    db,
    `SELECT ticket, kind, COUNT(*) AS n FROM events
      WHERE ticket IN (SELECT value FROM json_each(?)) AND kind IN (SELECT value FROM json_each(?))
      GROUP BY ticket, kind`,
  ).all(JSON.stringify(tickets), JSON.stringify(kinds)) as { ticket: string; kind: string; n: number }[];
  for (const r of rows) out.set(r.ticket, { ...(out.get(r.ticket) ?? {}), [r.kind]: r.n });
  return out;
}
