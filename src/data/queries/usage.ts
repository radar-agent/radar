// Reading the usage ledger grouped by one dimension (src/usage/report.ts: `radar usage --by`, /api/insights/usage), and
// the `usage` table's totals by harness and role (what holds and spending caps read).

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";

/** The key a field Radar couldn't pin (NULL) groups and filters by, shown as Unattributed. `(none)` filters the same. */
export const UNATTRIBUTED = "(unattributed)";
export const isUnattributed = (v: string) => v === UNATTRIBUTED || v === "(none)";
/** A row's stream: its own, General for a ticket's run no stream matches, Unattributed (NULL) with no ticket. */
export const STREAM_KEY = "(CASE WHEN stream IS NOT NULL THEN stream WHEN ticket IS NOT NULL THEN 'general' END)";
/** Requests a group holds: every row but a run's summary (which stands for a run, not a request). */
export const REQUESTS_N = "COALESCE(SUM(CASE WHEN grain = 'summary' THEN 0 ELSE 1 END), 0)";
/** Fresh tokens (what the model was sent new, wrote to the cache, and generated) and cache reads, kept apart. */
const FRESH = "input + cache_write + output";

/** Which ledger rows a report reads. `stream: "general"` is a ticket's run in no stream. */
export const UsageScope = Type.Object({
  since: Type.Optional(Type.Number()),
  until: Type.Optional(Type.Number()),
  ticket: Type.Optional(Type.String()),
  epoch: Type.Optional(Type.Number()),
  stream: Type.Optional(Type.String()),
  epic: Type.Optional(Type.String()),
  role: Type.Optional(Type.String()),
  repo: Type.Optional(Type.String()),
  kind: Type.Optional(Type.String()),
  harness: Type.Optional(Type.String()),
  stage: Type.Optional(Type.String()),
  workflow: Type.Optional(Type.String()),
});
export type UsageScope = Static<typeof UsageScope>;

export const SectionGroup = Type.Object({
  key: Type.String(),
  runs: Type.Number(),
  tokens: Type.Number(),
  avgTokens: Type.Number(),
  avgItems: Nullable(Type.Number()),
});
export type SectionGroup = Static<typeof SectionGroup>;

export const ToolGroup = Type.Object({
  key: Type.String(),
  calls: Type.Number(),
  failed: Type.Number(),
  ms: Type.Number(),
  argTokens: Type.Number(),
  resultTokens: Type.Number(),
});
export type ToolGroup = Static<typeof ToolGroup>;

/** A request group before its tool time is added (src/usage/report.ts RequestGroup). */
export const RequestGroupRow = Type.Object({
  key: Type.String(),
  runs: Type.Number(),
  requests: Type.Number(),
  input: Type.Number(),
  cacheRead: Type.Number(),
  cacheWrite: Type.Number(),
  output: Type.Number(),
  tokens: Type.Number(),
  fresh: Type.Number(),
  maxContext: Type.Number(),
  avgContext: Type.Number(),
  modelMs: Type.Number(),
  tools: Type.Number(),
});
export type RequestGroupRow = Static<typeof RequestGroupRow>;

export const KeyMs = Type.Object({ key: Type.String(), ms: Type.Number() });
export type KeyMs = Static<typeof KeyMs>;

const DAY = "strftime('%Y-%m-%d', at / 1000, 'unixepoch', 'localtime')";
/** The SQL expression a dimension groups by: a tag column, the local day, or the run (ticket#epoch). */
const keyExpr = (by: string) => (by === "day" ? DAY : by === "run" ? "ticket || '#' || epoch" : by === "stream" ? STREAM_KEY : by);

function where(s: UsageScope): { sql: string; args: (string | number)[] } {
  const parts: string[] = [];
  const args: (string | number)[] = [];
  const add = (sql: string, v: string | number) => {
    parts.push(sql);
    args.push(v);
  };
  if (s.since != null) add("at >= ?", s.since);
  if (s.until != null) add("at < ?", s.until);
  if (s.ticket) add("ticket = ?", s.ticket);
  if (s.epoch != null) add("epoch = ?", s.epoch);
  if (s.stream)
    s.stream === "general"
      ? parts.push("stream IS NULL AND ticket IS NOT NULL")
      : isUnattributed(s.stream)
        ? parts.push("stream IS NULL AND ticket IS NULL")
        : add("stream = ?", s.stream);
  for (const k of ["epic", "role", "repo", "kind", "harness", "stage", "workflow"] as const)
    if (s[k]) isUnattributed(s[k] as string) ? parts.push(`${k} IS NULL`) : add(`${k} = ?`, s[k] as string);
  return { sql: parts.length ? `WHERE ${parts.join(" AND ")}` : "", args };
}

/** Starting context by section within a scope, biggest first. */
export function sectionGroups(db: Db, s: UsageScope): SectionGroup[] {
  const w = where(s);
  return stmt(
    db,
    `SELECT section AS key, COUNT(DISTINCT COALESCE(ticket, '') || ':' || COALESCE(epoch, '') || ':' || at) AS runs, SUM(tokens) AS tokens,
        ROUND(AVG(tokens)) AS avgTokens, ROUND(AVG(items), 1) AS avgItems FROM run_context ${w.sql} GROUP BY section ORDER BY tokens DESC`,
  ).all(...w.args) as SectionGroup[];
}

/** Tool calls grouped by a tool_runs column (`tool`, `program`), most tokens first. A call with no program isn't a
 *  shell call (`(none)`), not something unattributed. */
export function toolGroups(db: Db, by: "tool" | "program", s: UsageScope): ToolGroup[] {
  const w = where(s);
  return stmt(
    db,
    `SELECT COALESCE(${by}, '(none)') AS key, COUNT(*) AS calls, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS failed, COALESCE(SUM(ms), 0) AS ms,
        SUM(arg_tokens) AS argTokens, SUM(result_tokens) AS resultTokens FROM tool_runs ${w.sql} GROUP BY 1 ORDER BY resultTokens + argTokens DESC, ms DESC`,
  ).all(...w.args) as ToolGroup[];
}

/** Requests grouped by a dimension (a tag column, `day` or `run`), most tokens first. */
export function requestGroups(db: Db, by: string, s: UsageScope): RequestGroupRow[] {
  const k = keyExpr(by);
  const w = where(s);
  return stmt(
    db,
    `SELECT COALESCE(${k}, '${UNATTRIBUTED}') AS key, COUNT(DISTINCT session) AS runs, ${REQUESTS_N} AS requests,
      SUM(input) AS input, SUM(cache_read) AS cacheRead, SUM(cache_write) AS cacheWrite, SUM(output) AS output,
      SUM(input + cache_read + cache_write + output) AS tokens, SUM(${FRESH}) AS fresh, MAX(context) AS maxContext,
      COALESCE(ROUND(AVG(CASE WHEN grain != 'summary' THEN context END)), 0) AS avgContext,
      COALESCE(SUM(CASE WHEN grain != 'summary' THEN ms END), 0) AS modelMs, SUM(tools) AS tools
    FROM requests ${w.sql} GROUP BY 1 ORDER BY fresh DESC, tokens DESC`,
  ).all(...w.args) as RequestGroupRow[];
}

/** Tool time grouped by the same dimension as requestGroups (tool_runs carry the same tags). */
export function toolMsGroups(db: Db, by: string, s: UsageScope): KeyMs[] {
  const k = keyExpr(by);
  const tw = where(s);
  return stmt(db, `SELECT COALESCE(${k}, '${UNATTRIBUTED}') AS key, COALESCE(SUM(ms), 0) AS ms FROM tool_runs ${tw.sql} GROUP BY 1`).all(
    ...tw.args,
  ) as KeyMs[];
}

/** Every run so far by harness and role, with tokens and cost. */
export function usageTotals(db: Db): Record<string, unknown>[] {
  return stmt(
    db,
    `SELECT harness, role, COUNT(*) AS runs, SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cache_read, SUM(cache_write) AS cache_write,
             ROUND(SUM(cost_usd), 4) AS usd, ROUND(AVG(context_tokens)) AS avg_context
           FROM usage GROUP BY harness, role ORDER BY usd DESC`,
  ).all() as Record<string, unknown>[];
}
