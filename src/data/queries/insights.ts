// The Insights breakdown's reads (src/usage/insights.ts): the usage ledger (requests, tool_runs, run_context) and the
// event log, folded by scope. A scope's WHERE is built here (insightWhere) and handed back opaque: the service passes it
// to the reads below and never sees SQL. Every query is the one the Insights page always ran, verbatim.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";
import { CAT_COL, CATEGORIES } from "../tables/requests.ts";
import { isUnattributed, REQUESTS_N, STREAM_KEY, UNATTRIBUTED } from "./usage.ts";

/** What a scope can filter on (src/usage/insights.ts InsightScope, without its range). */
export type InsightFilter = Partial<
  Record<
    | "stream"
    | "repo"
    | "role"
    | "config"
    | "machine"
    | "epic"
    | "ticket"
    | "run"
    | "session"
    | "kind"
    | "day"
    | "harness"
    | "connection"
    | "model",
    string
  >
>;
export type InsightWindow = { since: number; until: number | null };
/** A scope's WHERE over requests, tool_runs or run_context (they carry the same tags), ready to hand to the reads. */
export type InsightWhere = { readonly sql: string; readonly args: (string | number)[] };

/** The key a configuration groups by: `claude/subscription/opus@high`, or without `@` when no effort was set; a row
 *  that names none is Unattributed. */
const CONFIG = `(CASE WHEN config IS NULL THEN '${UNATTRIBUTED}' ELSE config || COALESCE('@' || effort, '') END)`;
const DAY = "strftime('%Y-%m-%d', at / 1000, 'unixepoch', 'localtime')";
const RUN_KEY = "COALESCE(ticket || '#' || epoch, 'session:' || session)";
const CAT_SUM = CATEGORIES.map((k) => `COALESCE(SUM(${CAT_COL[k]}), 0) AS ${k}`).join(", ");

/** The WHERE for a scope within a time window (null: all time). */
export function insightWhere(s: InsightFilter, win: InsightWindow | null): InsightWhere {
  const parts: string[] = [];
  const args: (string | number)[] = [];
  const add = (sql: string, ...v: (string | number)[]) => {
    parts.push(sql);
    args.push(...v);
  };
  if (win) {
    if (win.since > 0) add("at >= ?", win.since);
    if (win.until != null) add("at < ?", win.until);
  }
  // Unattributed (NULL: what Radar couldn't pin) is a value like any other; a stream's General is the runs of tickets
  // no stream matches, and a row with no ticket is in no stream at all (Unattributed).
  if (s.stream) {
    if (s.stream === "general") parts.push("stream IS NULL AND ticket IS NOT NULL");
    else if (isUnattributed(s.stream)) parts.push("stream IS NULL AND ticket IS NULL");
    else add("stream = ?", s.stream);
  }
  for (const k of ["repo", "role", "machine", "epic", "kind", "harness", "connection", "model"] as const)
    if (s[k]) isUnattributed(s[k] as string) ? parts.push(`${k} IS NULL`) : add(`${k} = ?`, s[k] as string);
  if (s.config) {
    const at = s.config.lastIndexOf("@");
    if (isUnattributed(s.config)) parts.push("config IS NULL");
    else if (at > 0) add("config = ? AND effort = ?", s.config.slice(0, at), s.config.slice(at + 1));
    else add("config = ? AND effort IS NULL", s.config);
  }
  if (s.ticket) add("ticket = ?", s.ticket);
  if (s.run) {
    const [t, e] = s.run.split("#") as [string, string];
    add("ticket = ? AND epoch = ?", t, Number(e));
  }
  if (s.session) add("session = ?", s.session);
  return { sql: parts.length ? `WHERE ${parts.join(" AND ")}` : "", args };
}
const and = (w: InsightWhere, sql: string): InsightWhere => ({ sql: w.sql ? `${w.sql} AND ${sql}` : `WHERE ${sql}`, args: w.args });
/** The scope narrowed to tool calls that ran a program (the program rankings). */
export const withProgram = (w: InsightWhere): InsightWhere => and(w, "program IS NOT NULL");

type Nums = Record<string, number>;

// ------------------------------------------------------------------------------------------------- categories
/** Per-category sums of the requests the ledger split (c_* set), with their context and the schemas' share. */
export function categorySplitTotals(db: Db, w: InsightWhere): Nums {
  return stmt(
    db,
    `SELECT ${CAT_SUM}, COALESCE(SUM(context), 0) AS context, COALESCE(SUM(c_schemas), 0) AS schemas FROM requests ${and(w, "c_system IS NOT NULL").sql}`,
  ).get(...w.args) as Nums;
}

/** Output's split: reasoning and tool-call tokens where counted, the output they cover, and all output. */
export function outputSplitTotals(db: Db, w: InsightWhere): Nums {
  return stmt(
    db,
    `SELECT COALESCE(SUM(CASE WHEN o_reasoning IS NOT NULL THEN o_reasoning END), 0) AS reasoning, COALESCE(SUM(CASE WHEN o_reasoning IS NOT NULL THEN o_calls END), 0) AS calls,
      COALESCE(SUM(CASE WHEN o_reasoning IS NOT NULL THEN output END), 0) AS split, COALESCE(SUM(output), 0) AS output FROM requests ${w.sql}`,
  ).get(...w.args) as Nums;
}

// ------------------------------------------------------------------------------------------------- time
/** Main-thread generating time, split by output shares, block counts, and the plausible-rate output for TPS. */
export function generationTotals(db: Db, w: InsightWhere): Nums {
  // A run's summary row carries its wall time, not a request's: it isn't generation.
  const main = and(w, "parent_tool IS NULL AND ms IS NOT NULL AND grain != 'summary'");
  const gen = "MAX(0, ms - COALESCE(ttft_ms, 0))";
  return stmt(
    db,
    `SELECT
      COALESCE(SUM(CASE WHEN output > 0 THEN ${gen} * 1.0 * COALESCE(o_reasoning, 0) / output ELSE 0 END), 0) AS reasoning,
      COALESCE(SUM(CASE WHEN output > 0 THEN ${gen} * 1.0 * COALESCE(o_calls, 0) / output ELSE 0 END), 0) AS calls,
      COALESCE(SUM(${gen}), 0) AS gen,
      SUM(CASE WHEN COALESCE(o_reasoning, 0) > 0 THEN 1 ELSE 0 END) AS rBlocks,
      SUM(CASE WHEN output - COALESCE(o_reasoning, 0) - COALESCE(o_calls, 0) > 0 THEN 1 ELSE 0 END) AS aBlocks,
      COALESCE(SUM(CASE WHEN ${gen} > 0 AND output * 1000.0 / ${gen} <= 1000 THEN output END), 0) AS tpsOut,
      COALESCE(SUM(CASE WHEN ${gen} > 0 AND output * 1000.0 / ${gen} <= 1000 THEN ${gen} END), 0) AS tpsMs
    FROM requests ${main.sql}`,
  ).get(...main.args) as Nums;
}

export const KeyMs = Type.Object({ key: Type.String(), ms: Type.Number() });
export type KeyMs = Static<typeof KeyMs>;

/** Main-thread tool time in scope, by tool. */
export function toolMsByTool(db: Db, w: InsightWhere): KeyMs[] {
  return stmt(db, `SELECT tool AS key, COALESCE(SUM(ms), 0) AS ms FROM tool_runs ${and(w, "parent_tool IS NULL").sql} GROUP BY tool`).all(
    ...w.args,
  ) as KeyMs[];
}

// ------------------------------------------------------------------------------------------------- roles
/** Per role: runs, sessions, requests, tokens, model time, category sums and output splits. */
export function roleRows(db: Db, w: InsightWhere): Record<string, number | string>[] {
  return stmt(
    db,
    `SELECT COALESCE(role, '${UNATTRIBUTED}') AS role, COUNT(DISTINCT ${RUN_KEY}) AS runs, COUNT(DISTINCT session) AS sessions, ${REQUESTS_N} AS requests,
      SUM(input + cache_read + cache_write + output) AS tokens, COALESCE(SUM(CASE WHEN parent_tool IS NULL AND grain != 'summary' THEN ms END), 0) AS modelMs,
      ${CAT_SUM}, SUM(CASE WHEN c_system IS NOT NULL THEN 1 ELSE 0 END) AS split,
      COALESCE(SUM(o_reasoning), 0) AS outReasoning, COALESCE(SUM(o_calls), 0) AS outCalls, COALESCE(SUM(CASE WHEN c_system IS NOT NULL THEN output END), 0) AS outSplit,
      COUNT(DISTINCT CASE WHEN c_system IS NOT NULL THEN ${RUN_KEY} END) AS splitRuns
    FROM requests ${w.sql} GROUP BY 1 ORDER BY tokens DESC`,
  ).all(...w.args) as Record<string, number | string>[];
}

/** Main-thread tool time per role. */
export function roleToolMs(db: Db, w: InsightWhere): { role: string; ms: number }[] {
  return stmt(
    db,
    `SELECT COALESCE(role, '${UNATTRIBUTED}') AS role, COALESCE(SUM(ms), 0) AS ms FROM tool_runs ${and(w, "parent_tool IS NULL").sql} GROUP BY 1`,
  ).all(...w.args) as { role: string; ms: number }[];
}

/** Each session's first main-thread request (split by category), averaged per role. */
export function roleStarts(db: Db, w: InsightWhere): Record<string, number | string>[] {
  const firstW = and(
    w,
    "parent_tool IS NULL AND c_system IS NOT NULL AND seq = (SELECT MIN(x.seq) FROM requests x WHERE x.session = requests.session AND x.parent_tool IS NULL)",
  );
  return stmt(
    db,
    `SELECT COALESCE(role, '${UNATTRIBUTED}') AS role, COUNT(*) AS k, AVG(context) AS context, ${CATEGORIES.map((k) => `AVG(${CAT_COL[k]}) AS ${k}`).join(", ")} FROM requests ${firstW.sql} GROUP BY 1`,
  ).all(...firstW.args) as Record<string, number | string>[];
}

/** Radar's sections per role, averaged per compile (run_context). */
export function roleSections(db: Db, cw: InsightWhere): { role: string; key: string; t: number }[] {
  return stmt(
    db,
    `SELECT COALESCE(role, '${UNATTRIBUTED}') AS role, section AS key, SUM(tokens) * 1.0 / COUNT(DISTINCT COALESCE(ticket, session, '') || ':' || COALESCE(epoch, '') || ':' || at) AS t FROM run_context ${cw.sql} GROUP BY 1, 2`,
  ).all(...cw.args) as { role: string; key: string; t: number }[];
}

export const TopRunRow = Type.Object({
  key: Type.String(),
  ticket: Nullable(Type.String()),
  epoch: Nullable(Type.Number()),
  session: Type.String(),
  role: Nullable(Type.String()),
  config: Nullable(Type.String()),
  kind: Nullable(Type.String()),
  tokens: Type.Number(),
  requests: Type.Number(),
  started: Type.Number(),
  ended: Type.Number(),
});
export type TopRunRow = Static<typeof TopRunRow>;

/** Every run's tokens per role, costliest first. */
export function roleTopRuns(db: Db, w: InsightWhere): (TopRunRow & { role: string })[] {
  return stmt(
    db,
    `SELECT COALESCE(role, '${UNATTRIBUTED}') AS role, ${RUN_KEY} AS key, MAX(ticket) AS ticket, MAX(epoch) AS epoch, MIN(session) AS session, MAX(${CONFIG}) AS config, MAX(kind) AS kind,
      SUM(input + cache_read + cache_write + output) AS tokens, ${REQUESTS_N} AS requests, MIN(at) AS started, MAX(at + COALESCE(ms, 0)) AS ended
    FROM requests ${w.sql} GROUP BY 1, 2 ORDER BY tokens DESC`,
  ).all(...w.args) as (TopRunRow & { role: string })[];
}

export const SkillRow = Type.Object({
  key: Type.String(),
  loads: Type.Number(),
  runs: Type.Number(),
  tokens: Type.Number(),
  failed: Type.Number(),
});
export type SkillRow = Static<typeof SkillRow>;

/** Skills loaded on demand, by name. */
export function skillRows(db: Db, w: InsightWhere): SkillRow[] {
  return stmt(
    db,
    `SELECT skill AS key, COUNT(*) AS loads, COUNT(DISTINCT ${RUN_KEY}) AS runs, SUM(arg_tokens + result_tokens) AS tokens, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS failed
    FROM tool_runs ${and(w, "skill IS NOT NULL").sql} GROUP BY skill ORDER BY loads DESC, tokens DESC LIMIT 30`,
  ).all(...w.args) as SkillRow[];
}

/** The skills section of every compile in scope (run_context): how many and their tokens. */
export function skillsSectionTotals(db: Db, cw: InsightWhere): { runs: number; tokens: number } {
  const w = and(cw, "section = 'skills'");
  return stmt(db, `SELECT COUNT(*) AS runs, COALESCE(SUM(tokens), 0) AS tokens FROM run_context ${w.sql}`).get(...w.args) as {
    runs: number;
    tokens: number;
  };
}

/** The runs that cost most (a run's role, kind and configuration are its worker's, not the review gate's). */
export function topRunRows(db: Db, w: InsightWhere, limit: number): TopRunRow[] {
  const own = (x: string) => `COALESCE(MAX(CASE WHEN kind != 'gate' THEN ${x} END), MAX(${x}))`;
  return stmt(
    db,
    `SELECT ${RUN_KEY} AS key, MAX(ticket) AS ticket, MAX(epoch) AS epoch, MIN(session) AS session, ${own("role")} AS role,
      ${own(CONFIG)} AS config, ${own("kind")} AS kind, SUM(input + cache_read + cache_write + output) AS tokens, ${REQUESTS_N} AS requests, MIN(at) AS started, MAX(at + COALESCE(ms, 0)) AS ended
    FROM requests ${w.sql} GROUP BY 1 ORDER BY tokens DESC LIMIT ?`,
  ).all(...w.args, limit) as TopRunRow[];
}

// ------------------------------------------------------------------------------------------------- totals
/** Requests in scope: counts, token classes, model and first-token time, the fullest window. */
export function requestTotals(db: Db, w: InsightWhere): Nums {
  return stmt(
    db,
    `SELECT ${REQUESTS_N} AS requests, COUNT(DISTINCT session) AS sessions,
      COUNT(DISTINCT CASE WHEN ticket IS NOT NULL THEN ticket || '#' || epoch END) + COUNT(DISTINCT CASE WHEN ticket IS NULL THEN session END) AS runs,
      COUNT(DISTINCT ticket) AS tickets,
      COALESCE(SUM(input), 0) AS input, COALESCE(SUM(cache_read), 0) AS cacheRead, COALESCE(SUM(cache_write), 0) AS cacheWrite, COALESCE(SUM(output), 0) AS output,
      COALESCE(SUM(CASE WHEN parent_tool IS NULL AND grain != 'summary' THEN ms END), 0) AS modelMs, COALESCE(SUM(CASE WHEN parent_tool IS NULL THEN ttft_ms END), 0) AS ttftMs,
      COUNT(ttft_ms) AS ttftKnown, COALESCE(MAX(context), 0) AS maxContext
    FROM requests ${w.sql}`,
  ).get(...w.args) as Nums;
}

/** Wall time of every session in scope (first request to the end of the last), summed; null with none. */
export function activeMs(db: Db, w: InsightWhere): number | null {
  return (
    stmt(
      db,
      `SELECT SUM(span) AS ms FROM (SELECT MAX(at + COALESCE(ms, 0)) - MIN(at) AS span FROM requests ${w.sql} GROUP BY session)`,
    ).get(...w.args) as { ms: number | null }
  ).ms;
}

/** Tool calls in scope: how many, how many failed, and main-thread time. */
export function toolTotals(db: Db, w: InsightWhere): { calls: number; failed: number; ms: number } {
  return stmt(
    db,
    `SELECT COUNT(*) AS calls, COALESCE(SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END), 0) AS failed,
      COALESCE(SUM(CASE WHEN parent_tool IS NULL THEN ms END), 0) AS ms FROM tool_runs ${w.sql}`,
  ).get(...w.args) as { calls: number; failed: number; ms: number };
}

/** How many tickets with requests in scope are done. */
export function finishedTickets(db: Db, w: InsightWhere): number {
  return (
    stmt(db, `SELECT COUNT(*) AS n FROM tickets WHERE status = 'done' AND id IN (SELECT DISTINCT ticket FROM requests ${w.sql})`).get(
      ...w.args,
    ) as { n: number }
  ).n;
}

/** The `usage` table's cost for the runs in scope: by session, or the run a summary row stands for (usage_id). */
export function costTotals(db: Db, w: InsightWhere): { usd: number; priced: number | null; runs: number } {
  return stmt(
    db,
    `SELECT COALESCE(SUM(cost_usd), 0) AS usd, SUM(CASE WHEN cost_usd > 0 THEN 1 ELSE 0 END) AS priced, COUNT(*) AS runs
    FROM usage WHERE session IN (SELECT DISTINCT session FROM requests ${w.sql})
      OR id IN (SELECT usage_id FROM requests ${and(w, "usage_id IS NOT NULL").sql})`,
  ).get(...w.args, ...w.args) as { usd: number; priced: number | null; runs: number };
}

export const Unattributed = Type.Object({
  tokens: Type.Number(),
  any: Type.Number(),
  role: Type.Number(),
  config: Type.Number(),
  connection: Type.Number(),
  model: Type.Number(),
  ticket: Type.Number(),
  stream: Type.Number(),
});
export type Unattributed = Static<typeof Unattributed>;

/** Tokens in scope on rows Radar couldn't pin, by field: who ran it (role), on what (configuration, connection, model),
 *  for which ticket (a ticket's run that names none), and in which stream (no ticket, so no stream). \`any\`: tokens with
 *  no role, configuration or model, the share Insights leads with. */
export function unattributedTotals(db: Db, w: InsightWhere): Unattributed {
  const t = "input + cache_read + cache_write + output";
  const when = (cond: string) => `COALESCE(SUM(CASE WHEN ${cond} THEN ${t} END), 0)`;
  return stmt(
    db,
    `SELECT COALESCE(SUM(${t}), 0) AS tokens, ${when("role IS NULL OR config IS NULL OR model IS NULL")} AS any, ${when("role IS NULL")} AS role,
      ${when("config IS NULL")} AS config, ${when("connection IS NULL")} AS connection, ${when("model IS NULL")} AS model,
      ${when("ticket IS NULL AND kind IN ('run', 'round', 'stepback')")} AS ticket, ${when("stream IS NULL AND ticket IS NULL")} AS stream
    FROM requests ${w.sql}`,
  ).get(...w.args) as Unattributed;
}

/** Every token in scope, or null with no requests. */
export function tokenTotal(db: Db, w: InsightWhere): number | null {
  return (
    stmt(db, `SELECT SUM(input + cache_read + cache_write + output) AS t FROM requests ${w.sql}`).get(...w.args) as { t: number | null }
  ).t;
}

// ------------------------------------------------------------------------------------------------- the carry-forward fold
export const FoldRequest = Type.Object({
  session: Type.String(),
  seq: Type.Number(),
  parent_tool: Nullable(Type.String()),
  ticket: Nullable(Type.String()),
  epoch: Nullable(Type.Number()),
  role: Nullable(Type.String()),
  at: Type.Number(),
  context: Type.Number(),
  output: Type.Number(),
  compacted: Type.Number(),
  legacy: Type.Number(),
});
export type FoldRequest = Static<typeof FoldRequest>;

/** Requests in scope, by session and number, with whether the ledger split them (legacy: not). */
export function foldRequests(db: Db, w: InsightWhere): FoldRequest[] {
  return stmt(
    db,
    `SELECT session, seq, parent_tool, ticket, epoch, role, at, context, output, compacted, c_system IS NULL AS legacy FROM requests ${w.sql} ORDER BY session, seq`,
  ).all(...w.args) as FoldRequest[];
}

/** Each tool call's tokens (arguments and result), with the request that asked for it. */
export function foldToolTokens(
  db: Db,
  w: InsightWhere,
): { session: string; request_seq: number | null; parent_tool: string | null; t: number }[] {
  return stmt(db, `SELECT session, request_seq, parent_tool, arg_tokens + result_tokens AS t FROM tool_runs ${w.sql}`).all(...w.args) as {
    session: string;
    request_seq: number | null;
    parent_tool: string | null;
    t: number;
  }[];
}

/** Radar's sections per run and role for these tickets (one chunk), averaged over the times each compiled. */
export function runSectionsFor(db: Db, tickets: string[]): { ticket: string; epoch: number; role: string; section: string; t: number }[] {
  return stmt(
    db,
    `SELECT ticket, epoch, role, section, SUM(tokens) * 1.0 / COUNT(DISTINCT at) AS t FROM run_context WHERE ticket IN (${tickets.map(() => "?").join(",")}) GROUP BY ticket, epoch, role, section`,
  ).all(...tickets) as { ticket: string; epoch: number; role: string; section: string; t: number }[];
}

// ------------------------------------------------------------------------------------------------- days and rankings
export const DayClasses = Type.Object({
  day: Type.String(),
  input: Type.Number(),
  cacheRead: Type.Number(),
  cacheWrite: Type.Number(),
  output: Type.Number(),
  requests: Type.Number(),
});
export type DayClasses = Static<typeof DayClasses>;

/** Token classes and requests per local day, oldest first. */
export function dayRows(db: Db, w: InsightWhere): DayClasses[] {
  return stmt(
    db,
    `SELECT ${DAY} AS day, SUM(input) AS input, SUM(cache_read) AS cacheRead, SUM(cache_write) AS cacheWrite, SUM(output) AS output, ${REQUESTS_N} AS requests
      FROM requests ${w.sql} GROUP BY 1 ORDER BY 1`,
  ).all(...w.args) as DayClasses[];
}

/** Tokens, requests and runs per local day. */
export function heatmapRows(db: Db, w: InsightWhere): { day: string; tokens: number; requests: number; runs: number }[] {
  return stmt(
    db,
    `SELECT ${DAY} AS day, SUM(input + cache_read + cache_write + output) AS tokens, ${REQUESTS_N} AS requests, COUNT(DISTINCT ${RUN_KEY}) AS runs FROM requests ${w.sql} GROUP BY 1`,
  ).all(...w.args) as { day: string; tokens: number; requests: number; runs: number }[];
}

/** What a ranking groups by: a stream (a ticket in none is General; no ticket, Unattributed), a repo, role or machine, or a configuration with its effort. */
export type RankBy = "stream" | "repo" | "role" | "config" | "machine";
const RANK_KEY: Record<RankBy, string> = {
  stream: STREAM_KEY,
  repo: "repo",
  role: "role",
  config: CONFIG,
  machine: "machine",
};

export const RankBase = Type.Object({
  key: Type.String(),
  requests: Type.Number(),
  runs: Type.Number(),
  input: Type.Number(),
  cacheRead: Type.Number(),
  cacheWrite: Type.Number(),
  output: Type.Number(),
  tokens: Type.Number(),
  modelMs: Type.Number(),
});
export type RankBase = Static<typeof RankBase>;

/** The top 50 groups by tokens. */
export function rankRows(db: Db, w: InsightWhere, by: RankBy): RankBase[] {
  const key = RANK_KEY[by];
  return stmt(
    db,
    `SELECT COALESCE(${key}, '${UNATTRIBUTED}') AS key, ${REQUESTS_N} AS requests,
      COUNT(DISTINCT CASE WHEN ticket IS NOT NULL THEN ticket || '#' || epoch END) + COUNT(DISTINCT CASE WHEN ticket IS NULL THEN session END) AS runs,
      SUM(input) AS input, SUM(cache_read) AS cacheRead, SUM(cache_write) AS cacheWrite, SUM(output) AS output,
      SUM(input + cache_read + cache_write + output) AS tokens, COALESCE(SUM(CASE WHEN parent_tool IS NULL AND grain != 'summary' THEN ms END), 0) AS modelMs
    FROM requests ${w.sql} GROUP BY 1 ORDER BY tokens DESC LIMIT 50`,
  ).all(...w.args) as RankBase[];
}

/** Main-thread tool time per group. */
export function rankToolMs(db: Db, w: InsightWhere, by: RankBy): KeyMs[] {
  const key = RANK_KEY[by];
  return stmt(
    db,
    `SELECT COALESCE(${key}, '${UNATTRIBUTED}') AS key, COALESCE(SUM(ms), 0) AS ms FROM tool_runs ${and(w, "parent_tool IS NULL").sql} GROUP BY 1`,
  ).all(...w.args) as KeyMs[];
}

/** Done tickets per group. */
export function rankFinished(db: Db, w: InsightWhere, by: RankBy): { key: string; n: number }[] {
  const key = RANK_KEY[by];
  return stmt(
    db,
    `SELECT x.key, COUNT(*) AS n FROM (SELECT DISTINCT COALESCE(${key}, '${UNATTRIBUTED}') AS key, ticket FROM requests ${and(w, "ticket IS NOT NULL").sql}) x
      JOIN tickets t ON t.id = x.ticket AND t.status = 'done' GROUP BY x.key`,
  ).all(...w.args) as { key: string; n: number }[];
}

export const ToolRankRow = Type.Object({
  key: Type.String(),
  calls: Type.Number(),
  failed: Type.Number(),
  ms: Type.Number(),
  maxMs: Type.Number(),
  tokens: Type.Number(),
});
export type ToolRankRow = Static<typeof ToolRankRow>;

/** Tool calls grouped by tool or program, the top 30 by tokens or time. */
export function toolRanking(db: Db, w: InsightWhere, key: "tool" | "program", order: "tokens" | "ms" = "tokens"): ToolRankRow[] {
  return stmt(
    db,
    `SELECT ${key} AS key, COUNT(*) AS calls, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS failed, COALESCE(SUM(ms), 0) AS ms, COALESCE(MAX(ms), 0) AS maxMs,
      SUM(arg_tokens + result_tokens) AS tokens FROM tool_runs ${w.sql} GROUP BY 1 ORDER BY ${order === "ms" ? "ms" : "tokens"} DESC LIMIT 30`,
  ).all(...w.args) as ToolRankRow[];
}

export const SectionRankRow = Type.Object({
  key: Type.String(),
  runs: Type.Number(),
  tokens: Type.Number(),
  avgTokens: Type.Number(),
  avgItems: Nullable(Type.Number()),
});
export type SectionRankRow = Static<typeof SectionRankRow>;

/** Starting-context sections (run_context), the top 30 by tokens. */
export function sectionRanking(db: Db, cw: InsightWhere): SectionRankRow[] {
  return stmt(
    db,
    `SELECT section AS key, COUNT(DISTINCT COALESCE(ticket, '') || ':' || COALESCE(epoch, '') || ':' || at) AS runs, SUM(tokens) AS tokens,
      ROUND(AVG(tokens)) AS avgTokens, ROUND(AVG(items), 1) AS avgItems FROM run_context ${cw.sql} GROUP BY section ORDER BY tokens DESC LIMIT 30`,
  ).all(...cw.args) as SectionRankRow[];
}

/** The rules section by repo, then role, the top 20 by tokens. */
export function rulesRanking(db: Db, cw: InsightWhere): SectionRankRow[] {
  const w = and(cw, "section = 'rules'");
  return stmt(
    db,
    `SELECT COALESCE(repo, '(no repo)') || ' · ' || COALESCE(role, '?') AS key, COUNT(*) AS runs, SUM(tokens) AS tokens, ROUND(AVG(tokens)) AS avgTokens, ROUND(AVG(items), 1) AS avgItems
      FROM run_context ${w.sql} GROUP BY 1 ORDER BY tokens DESC LIMIT 20`,
  ).all(...w.args) as SectionRankRow[];
}

export const RunRow = Type.Object({
  ticket: Type.String(),
  epoch: Type.Number(),
  started: Type.Number(),
  ended: Type.Number(),
  requests: Type.Number(),
  sessions: Type.Number(),
  tokens: Type.Number(),
  kind: Nullable(Type.String()),
  role: Nullable(Type.String()),
  config: Nullable(Type.String()),
});
export type RunRow = Static<typeof RunRow>;

/** Ticket runs in scope, newest first (at most 500), each with its worker's usual kind, role and configuration. */
export function runRows(db: Db, w: InsightWhere): RunRow[] {
  return stmt(
    db,
    `SELECT ticket, epoch, MIN(at) AS started, MAX(at + COALESCE(ms, 0)) AS ended, ${REQUESTS_N} AS requests, COUNT(DISTINCT session) AS sessions,
      SUM(input + cache_read + cache_write + output) AS tokens,
      (SELECT kind FROM requests x WHERE x.ticket = r.ticket AND x.epoch = r.epoch AND x.kind != 'gate' GROUP BY kind ORDER BY COUNT(*) DESC LIMIT 1) AS kind,
      (SELECT role FROM requests x WHERE x.ticket = r.ticket AND x.epoch = r.epoch AND x.kind != 'gate' GROUP BY role ORDER BY COUNT(*) DESC LIMIT 1) AS role,
      (SELECT ${CONFIG} FROM requests x WHERE x.ticket = r.ticket AND x.epoch = r.epoch AND x.kind != 'gate' GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1) AS config
    FROM requests r ${and(w, "ticket IS NOT NULL").sql} GROUP BY ticket, epoch ORDER BY started DESC LIMIT 500`,
  ).all(...w.args) as RunRow[];
}

// ------------------------------------------------------------------------------------------------- one run
export const EventRaw = Type.Object({
  seq: Type.Number(),
  at: Type.Number(),
  actor: Type.String(),
  kind: Type.String(),
  ticket: Type.String(),
  payload: Type.String(),
});
export type EventRaw = Static<typeof EventRaw>;

/** A ticket's events of these kinds, oldest first, payloads as stored. */
export function ticketEvents(db: Db, ticket: string, kinds: string[]): Omit<EventRaw, "ticket">[] {
  return stmt(
    db,
    `SELECT seq, at, actor, kind, payload FROM events WHERE ticket = ? AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY seq`,
  ).all(ticket, ...kinds) as Omit<EventRaw, "ticket">[];
}

/** These tickets' (one chunk) events of these kinds, oldest first, payloads as stored. */
export function eventsForTickets(db: Db, tickets: string[], kinds: string[]): EventRaw[] {
  return stmt(
    db,
    `SELECT seq, at, actor, kind, ticket, payload FROM events WHERE ticket IN (${tickets.map(() => "?").join(",")}) AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY seq`,
  ).all(...tickets, ...kinds) as EventRaw[];
}

/** The fullest window seen on this configuration (and effort) right before a compaction, or null. */
export function compactedContextMax(db: Db, config: string, effort: string | null): number | null {
  return (
    stmt(
      db,
      `SELECT MAX(p.context) AS ctx FROM requests r JOIN requests p ON p.session = r.session AND p.parent_tool IS r.parent_tool
      AND p.seq = (SELECT MAX(q.seq) FROM requests q WHERE q.session = r.session AND q.parent_tool IS r.parent_tool AND q.seq < r.seq)
    WHERE r.compacted = 1 AND r.config = ? AND r.effort IS ?`,
    ).get(config, effort) as { ctx: number | null }
  ).ctx;
}

/** One run (a ticket's, under an epoch) or one of Radar's sessions. */
export type RunWhich = { ticket: string; epoch: number } | { session: string };
const runFilter = (w: RunWhich) =>
  "ticket" in w ? { sql: "ticket = ? AND epoch = ?", args: [w.ticket, w.epoch] } : { sql: "session = ?", args: [w.session] };

/** A run's requests, in order, with every column the run view reads. */
export function runRequests(db: Db, which: RunWhich): Record<string, unknown>[] {
  const filter = runFilter(which);
  return stmt(
    db,
    `SELECT session, seq, parent_tool, role, kind, at, ms, ttft_ms, input, cache_read, cache_write, output, context, tools, compacted, config, effort, model,
      ${CATEGORIES.map((k) => CAT_COL[k]).join(", ")}, o_reasoning, o_calls
      FROM requests WHERE ${filter.sql} ORDER BY at, seq`,
  ).all(...filter.args) as Record<string, unknown>[];
}

/** A run's tool calls, in order (at most 3000). */
export function runTools(db: Db, which: RunWhich): Record<string, unknown>[] {
  const filter = runFilter(which);
  return stmt(
    db,
    `SELECT session, request_seq, parent_tool, at, ms, tool, program, ok, arg_tokens + result_tokens AS tokens, skill FROM tool_runs WHERE ${filter.sql} ORDER BY at LIMIT 3000`,
  ).all(...filter.args) as Record<string, unknown>[];
}

/** A ticket run's starting-context sections for a role, averaged per compile, biggest first. */
export function runSections(db: Db, ticket: string, epoch: number | null, role: string | null): { key: string; t: number }[] {
  return stmt(
    db,
    "SELECT section AS key, SUM(tokens) * 1.0 / COUNT(DISTINCT at) AS t FROM run_context WHERE ticket = ? AND epoch = ? AND role IS ? GROUP BY section ORDER BY t DESC",
  ).all(ticket, epoch, role) as { key: string; t: number }[];
}

/** A session's starting-context sections, averaged per compile, biggest first. */
export function sessionSections(db: Db, session: string): { key: string; t: number }[] {
  return stmt(
    db,
    "SELECT section AS key, SUM(tokens) * 1.0 / COUNT(DISTINCT at) AS t FROM run_context WHERE session = ? GROUP BY section ORDER BY t DESC",
  ).all(session) as { key: string; t: number }[];
}

// ------------------------------------------------------------------------------------------------- waste
export const WasteRunRow = Type.Object({
  ticket: Type.String(),
  epoch: Type.Number(),
  at: Type.Number(),
  tokens: Type.Number(),
  round: Type.Number(),
  role: Nullable(Type.String()),
  config: Nullable(Type.String()),
});
export type WasteRunRow = Static<typeof WasteRunRow>;

/** Every ticket run in scope: its start, tokens, whether it ran as a PR round, and its worker's role and configuration. */
export function wasteRuns(db: Db, w: InsightWhere): WasteRunRow[] {
  return stmt(
    db,
    `SELECT ticket, epoch, MIN(at) AS at, SUM(input + cache_read + cache_write + output) AS tokens,
      MAX(CASE WHEN kind = 'round' THEN 1 ELSE 0 END) AS round,
      (SELECT role FROM requests x WHERE x.ticket = r.ticket AND x.epoch = r.epoch AND x.kind != 'gate' GROUP BY role ORDER BY COUNT(*) DESC LIMIT 1) AS role,
      (SELECT ${CONFIG} FROM requests x WHERE x.ticket = r.ticket AND x.epoch = r.epoch AND x.kind != 'gate' GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1) AS config
    FROM requests r ${and(w, "ticket IS NOT NULL").sql} GROUP BY ticket, epoch`,
  ).all(...w.args) as WasteRunRow[];
}
