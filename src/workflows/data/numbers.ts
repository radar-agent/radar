// What each stage of the flow did over a window, from the run records and the usage ledger: per stage, role and
// workflow, the runs, how they ended and what they spent; and for the stage that made a ticket's work, what the work
// cost after it (its review, PR rounds and step-backs), charged back to the role and workflow that made it.
import { type Db, stmt } from "../../data/db.ts";

/** One stage × role × workflow's runs since the window began. `runs` counts a worker's runs, or for a one-shot stage
 *  its sessions; `back` and `failed` only a worker's. `fresh`: input + cache writes + output tokens. */
export type NodeRow = {
  stage: string;
  role: string;
  workflow: string | null;
  runs: number;
  back: number;
  failed: number;
  ms: number;
  fresh: number;
  cached: number;
};

/** For the stage that did a ticket's first run: per role and workflow, the tickets, and the fresh tokens, PR rounds
 *  and step-backs those tickets took after that stage. */
export type AfterRow = {
  stage: string;
  role: string;
  workflow: string | null;
  tickets: number;
  fresh: number;
  rounds: number;
  stepbacks: number;
};

const STAGE_OF = "COALESCE(w.stage, t.stage, CASE WHEN t.repo IS NULL THEN 'research' ELSE 'build' END)";

/** Each stage × role × workflow since `since`. Worker runs come from their records; one-shots from the ledger. */
export function nodeRows(db: Db, since: number): NodeRow[] {
  const worker = stmt(
    db,
    `SELECT ${STAGE_OF} AS stage, COALESCE(w.role, t.role, '') AS role, w.workflow AS workflow,
            COUNT(*) AS runs,
            SUM(CASE WHEN w.outcome IN ('done', 'review') THEN 1 ELSE 0 END) AS back,
            SUM(CASE WHEN w.outcome IN ('failed', 'lease_expired') THEN 1 ELSE 0 END) AS failed,
            SUM(COALESCE(w.ended_at, w.started_at) - w.started_at) AS ms
       FROM workers w JOIN tickets t ON t.id = w.ticket
      WHERE w.started_at >= ?
      GROUP BY 1, 2, 3`,
  ).all(since) as Omit<NodeRow, "fresh" | "cached">[];
  const spent = stmt(
    db,
    `SELECT stage, COALESCE(role, '') AS role, workflow, COUNT(DISTINCT session) AS sessions,
            SUM(input + cache_write + output) AS fresh, SUM(cache_read) AS cached
       FROM requests WHERE at >= ? AND stage IS NOT NULL
      GROUP BY 1, 2, 3`,
  ).all(since) as { stage: string; role: string; workflow: string | null; sessions: number; fresh: number; cached: number }[];
  const key = (r: { stage: string; role: string; workflow: string | null }) => `${r.stage}\0${r.role}\0${r.workflow ?? ""}`;
  const out = new Map<string, NodeRow>();
  for (const r of worker) out.set(key(r), { ...r, fresh: 0, cached: 0 });
  for (const s of spent) {
    const r = out.get(key(s));
    if (r) Object.assign(r, { fresh: s.fresh, cached: s.cached });
    else
      out.set(key(s), {
        stage: s.stage,
        role: s.role,
        workflow: s.workflow,
        runs: s.sessions,
        back: 0,
        failed: 0,
        ms: 0,
        fresh: s.fresh,
        cached: s.cached,
      });
  }
  return [...out.values()];
}

/** What tickets whose first run started since `since` cost after it, by the stage, role and workflow of that run. */
export function afterRows(db: Db, since: number): AfterRow[] {
  return stmt(
    db,
    `WITH firsts AS (
       SELECT w.ticket, ${STAGE_OF} AS stage, COALESCE(w.role, t.role, '') AS role, w.workflow AS workflow
         FROM workers w JOIN tickets t ON t.id = w.ticket
        WHERE w.started_at >= ? AND w.epoch = (SELECT MIN(x.epoch) FROM workers x WHERE x.ticket = w.ticket)
     )
     SELECT f.stage, f.role, f.workflow, COUNT(*) AS tickets,
            COALESCE(SUM((SELECT SUM(r.input + r.cache_write + r.output) FROM requests r
                            WHERE r.ticket = f.ticket AND r.stage IS NOT NULL AND r.stage <> f.stage)), 0) AS fresh,
            COALESCE(SUM((SELECT COUNT(*) FROM events e WHERE e.ticket = f.ticket AND e.kind = 'pr_round')), 0) AS rounds,
            COALESCE(SUM((SELECT COUNT(*) FROM events e WHERE e.ticket = f.ticket AND e.kind = 'review_stepback')), 0) AS stepbacks
       FROM firsts f GROUP BY 1, 2, 3`,
  ).all(since) as AfterRow[];
}

/** One call a worker's run made (`tool_calls`: a shell command's text, or a tool's name and target), with its run's
 *  stage, role, ticket and fresh tokens, for runs started since `since`, in order. */
export type RunCall = {
  ticket: string;
  epoch: number;
  stage: string;
  role: string;
  fresh: number;
  what: string;
  kind: string;
};

export function runCalls(db: Db, since: number): RunCall[] {
  return stmt(
    db,
    `SELECT w.ticket, w.epoch, ${STAGE_OF} AS stage, COALESCE(w.role, t.role, '') AS role,
            COALESCE((SELECT SUM(r.input + r.cache_write + r.output) FROM requests r WHERE r.ticket = w.ticket AND r.epoch = w.epoch), 0) AS fresh,
            c.what, c.kind
       FROM workers w JOIN tickets t ON t.id = w.ticket JOIN tool_calls c ON c.ticket = w.ticket AND c.epoch = w.epoch
      WHERE w.started_at >= ? AND w.ended_at IS NOT NULL AND COALESCE(w.route, '') != 'script' AND c.kind != 'reset'
      ORDER BY w.ticket, w.epoch, c.seq`,
  ).all(since) as RunCall[];
}
