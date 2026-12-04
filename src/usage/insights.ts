// The Insights breakdown (/api/insights?scope=…): one query over the usage ledger (src/usage/ledger.ts) that returns the
// same shape for any scope, so the Insights page, a ticket's page and a workstream's page draw the same cards. A scope
// is any combination of tags plus a time range: `stream:ui,role:coder`, `ticket:rd-k3x9qa`, `run:rd-k3x9qa#2`.
//
// Tokens first, then time (docs/plans/insights.md). Totals are the provider's own numbers; the split of what the context
// held (the harness's prompt, Radar's sections, tool results, the agent's own output carried forward) is an estimate,
// marked so, scaled to add up to the exact total. Nothing here is stored: every number is a fold of the ledger and the
// event log, read when asked.
import type { Db } from "../data/db.ts";
import {
  activeMs,
  categorySplitTotals,
  compactedContextMax,
  costTotals,
  dayRows,
  eventsForTickets,
  finishedTickets,
  foldRequests,
  foldToolTokens,
  generationTotals,
  heatmapRows,
  type InsightWhere,
  insightWhere,
  outputSplitTotals,
  type RankBy,
  rankFinished,
  rankRows,
  rankToolMs,
  requestTotals,
  roleRows,
  roleSections,
  roleStarts,
  roleToolMs,
  roleTopRuns,
  rulesRanking,
  runRequests,
  runRows,
  runSections,
  runSectionsFor,
  runTools as runToolRows,
  sectionRanking,
  sessionSections,
  skillRows,
  skillsSectionTotals,
  ticketEvents,
  tokenTotal,
  toolMsByTool,
  toolRanking,
  toolTotals,
  topRunRows,
  unattributedTotals,
  wasteRuns,
  withProgram,
} from "../data/queries/insights.ts";
import { UNATTRIBUTED } from "../data/queries/usage.ts";
import { isAgentDown } from "../harness/down.ts";
import { adapterOf, modelInfo } from "../harness/registry.ts";
import { parseRoute } from "../harness/routes.ts";
import { instant, nowMs, systemZone } from "../lib/time.ts";
import { anchor, CAT_COL, CATEGORIES, CATEGORY_LABEL, type Category, type Cats, sumCats, zeroCats } from "./categories.ts";
import { coveredSince } from "./ledger.ts";
import { fmtTokens } from "./report.ts";

/** What a scope can name. `config` is a configuration, `harness/connection/model@effort`. */
export const SCOPE_KEYS = [
  "stream",
  "repo",
  "role",
  "config",
  "machine",
  "epic",
  "ticket",
  "run",
  "session",
  "kind",
  "day",
  "harness",
  "connection",
  "model",
] as const;
export type ScopeKey = (typeof SCOPE_KEYS)[number];
export type Range = "today" | "7d" | "30d" | "all";
export const RANGES: Range[] = ["today", "7d", "30d", "all"];

export type InsightScope = Partial<Record<ScopeKey, string>> & { range: Range };

export class InsightScopeError extends Error {
  override name = "InsightScopeError";
}

/** `stream:ui,role:coder` (commas between, the first colon splits; values may hold colons, `@` and `#`). */
export function parseInsightScope(s: string | undefined, range: string | undefined = "7d"): InsightScope {
  if (!(RANGES as string[]).includes(range)) throw new InsightScopeError(`since is one of ${RANGES.join(", ")}`);
  const out: InsightScope = { range: range as Range };
  for (const part of (s ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)) {
    const i = part.indexOf(":");
    const k = part.slice(0, i) as ScopeKey;
    const v = part.slice(i + 1);
    if (i < 1 || !v || !(SCOPE_KEYS as readonly string[]).includes(k))
      throw new InsightScopeError(`a scope is key:value pairs, comma-separated; keys: ${SCOPE_KEYS.join(", ")}`);
    if (k === "run" && !/^[^#]+#\d+$/.test(v)) throw new InsightScopeError("run:<ticket>#<epoch>");
    if (k === "day" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new InsightScopeError("day:YYYY-MM-DD");
    out[k] = v;
  }
  return out;
}

export const scopeText = (s: InsightScope) =>
  SCOPE_KEYS.filter((k) => s[k])
    .map((k) => `${k}:${s[k]}`)
    .join(",");

// Days are the machine's local days: the zone SQLite's 'localtime' reads (the system clock's, systemZone), so a day's
// rows and its bounds agree. Temporal carries month ends and daylight saving.
const zoned = (ms: number) => instant(ms).toZonedDateTimeISO(systemZone(ms));
/** Local midnight `days` days after the day `ms` falls in. */
const midnight = (ms: number, days = 0) =>
  zoned(ms)
    .toPlainDate()
    .add({ days })
    .toZonedDateTime({ timeZone: systemZone(ms) }).epochMilliseconds;
const dayKey = (ms: number) => zoned(ms).toPlainDate().toString();
const dayStart = (key: string) => Temporal.PlainDate.from(key).toZonedDateTime({ timeZone: systemZone() }).epochMilliseconds;

export type Window = { since: number; until: number | null };

/** The time window a scope covers: its day, else its range in whole local days, today included. A run is all time. */
export function window(s: InsightScope, now = nowMs()): Window {
  if (s.day) return { since: dayStart(s.day), until: midnight(dayStart(s.day), 1) };
  if (s.range === "all" || s.run || s.session) return { since: 0, until: null };
  return { since: midnight(now, s.range === "today" ? 0 : s.range === "7d" ? -6 : -29), until: null };
}

type Where = InsightWhere;
/** The WHERE for a scope over requests, tool_runs or run_context (they carry the same tags), within a time window. */
const where = (s: InsightScope, win: Window | null): Where => insightWhere(s, win);

// ------------------------------------------------------------------------------------------------- shapes
export type Classes = { input: number; cacheRead: number; cacheWrite: number; output: number };
export type Totals = Classes & {
  tokens: number;
  /** Fresh tokens: input + cache writes + output. Cache reads (most of a long run's tokens, and cheap) stay apart, so
   *  the headline isn't one long conversation re-reading its context. */
  fresh: number;
  requests: number;
  runs: number;
  sessions: number;
  tickets: number;
  finished: number;
  /** Cache reads over everything the model read (fresh input, cache reads and writes). */
  cacheHit: number | null;
  tokensPerFinished: number | null;
  /** Wall time of every agent session (first request to the end of the last); model time; time to first token. */
  activeMs: number;
  modelMs: number;
  ttftMs: number;
  ttftKnown: number;
  tools: number;
  toolsFailed: number;
  toolMs: number;
  msPerFinished: number | null;
  maxContext: number;
  /** Dollars the provider charged for the runs in scope (the `usage` table, per run); how many of them had a price. */
  costUsd: number;
  pricedRuns: number;
  usageRuns: number;
};
/** What the tokens were, by category (src/usage/categories.ts): what every request's window held plus what it
 *  generated, adding up to `totals.tokens` exactly. Shares are estimates (≈) but for reasoning output, which the
 *  provider counts. */
export type CatSlice = { key: Category; label: string; tokens: number; estimated: boolean };
export type CategoryBreakdown = {
  slices: CatSlice[];
  /** The part of it the windows held, and the output's split. */
  window: Cats;
  output: { reasoning: number; answers: number; calls: number };
  /** Share of the tokens from requests the ledger split by category; the rest is split by the older carry-forward. */
  covered: number;
  /** Whether System prompt and Tool schemas could be told apart (the harness reported both): when not, System prompt
   *  holds both. */
  split: boolean;
};
export type TimeKey = "ttft" | "reasoning" | "answers" | "toolArgs" | "toolRuns" | "overhead";
export type TimeStat = { key: TimeKey; label: string; ms: number; count: number; unit: string; estimated: boolean };
export type TimeStats = { slices: TimeStat[]; families: TimeSlice[]; tps: number | null; generationMs: number };
export type RoleRow = {
  role: string;
  runs: number;
  sessions: number;
  requests: number;
  tokens: number;
  avgTokens: number;
  modelMs: number;
  toolMs: number;
  /** The first request of each of its sessions, averaged by category: what the role starts with (≈). */
  start: Cats | null;
  startContext: number;
  /** Per run, by category: everything it spent (≈). */
  perRun: Cats | null;
  /** Radar's sections in its starting context, averaged per compile. */
  sections: { key: string; avgTokens: number }[];
  costliest: TopRun[];
};
export type TopRun = {
  key: string;
  ticket: string | null;
  epoch: number | null;
  session: string;
  role: string | null;
  config: string | null;
  kind: string | null;
  tokens: number;
  requests: number;
  started: number;
  ended: number;
};
export type SkillRow = { key: string; loads: number; runs: number; tokens: number; failed: number };
export type Slice = { key: string; label: string; tokens: number; estimated: boolean };
export type TimeSlice = { key: string; label: string; ms: number; estimated: boolean };
export type DayRow = Classes & { day: string; tokens: number; fresh: number; requests: number };
export type RankRow = Classes & {
  key: string;
  tokens: number;
  requests: number;
  runs: number;
  modelMs: number;
  toolMs: number;
  finished: number;
  perFinished: number | null;
};
export type ToolRow = { key: string; calls: number; failed: number; ms: number; maxMs: number; tokens: number };
export type SectionRow = { key: string; runs: number; tokens: number; avgTokens: number; avgItems: number | null };
export type WasteReason = "reaped" | "infra" | "rerun" | "nocommits";
export const WASTE_LABEL: Record<WasteReason, string> = {
  reaped: "reaped after a hand-back",
  infra: "cut short by infrastructure",
  rerun: "PR rounds that re-ran checks",
  nocommits: "PR rounds with no commits",
};
export type WasteRun = {
  ticket: string;
  epoch: number;
  reason: WasteReason;
  why: string;
  tokens: number;
  role: string | null;
  config: string | null;
  at: number;
};
export type Waste = {
  tokens: number;
  share: number | null;
  runs: number;
  reasons: { reason: WasteReason; label: string; runs: number; tokens: number }[];
  top: WasteRun[];
};
export type RunSummary = {
  ticket: string;
  epoch: number;
  kind: string;
  role: string | null;
  config: string | null;
  started: number;
  ended: number;
  requests: number;
  tokens: number;
  sessions: number;
};
export type RunRequest = Classes & {
  seq: number;
  session: string;
  role: string | null;
  kind: string | null;
  sub: boolean;
  at: number;
  ms: number | null;
  ttftMs: number | null;
  context: number;
  tools: number;
  compacted: boolean;
  /** Its window by category (≈, adding up to `context`); null for a request recorded before the ledger split them. */
  cats: Cats | null;
  /** Its output's split (reasoning exact when the provider counts it). */
  out: { reasoning: number; answers: number; calls: number } | null;
};
export type RunTool = {
  seq: number | null;
  session: string;
  sub: boolean;
  at: number;
  ms: number | null;
  tool: string;
  program: string | null;
  ok: boolean | null;
  tokens: number;
  skill: string | null;
};
export type Marker = { at: number; seq: number | null; kind: "compaction" | "round" | "review" | "jump" | "run" | "skill"; label: string };
export type Strip = { kind: "setup" | "model" | "tool" | "gate" | "overhead"; start: number; end: number; label: string }[];
export type RunDetail = {
  /** A ticket's run, or (ticket null) one of Radar's own sessions. */
  ticket: string | null;
  epoch: number | null;
  session: string | null;
  kind: string;
  role: string | null;
  config: string | null;
  model: string | null;
  started: number;
  ended: number;
  claimedAt: number | null;
  releasedAt: number | null;
  /** The model's window, from the harness's catalog; null when it doesn't say. */
  window: number | null;
  /** Where the harness compacts on its own: the bar's hatched headroom. `harness`: its adapter says (a setting it
   *  reads); `observed`: the fullest window the ledger saw on this configuration right before a compaction. */
  compactAt: number | null;
  compactSource: "harness" | "observed" | null;
  /** The last main-thread request: its window, exactly by class, and what it held (≈). */
  current: { context: number; classes: Classes; parts: Slice[]; cats: Cats | null } | null;
  /** Radar's sections in the run's starting context (the breakdown of Injected context and Skill injections). */
  sections: { key: string; tokens: number }[];
  requests: RunRequest[];
  tools: RunTool[];
  markers: Marker[];
  strip: Strip;
};
/** Tokens on rows Radar couldn't pin (stored NULL, shown as Unattributed): `share` of every token in scope on a row
 *  with no role, configuration or model, and each field's own tokens (`key`: the scope key that filters to them, when
 *  there is one). */
export type UnattributedShare = {
  tokens: number;
  share: number | null;
  fields: { field: "role" | "config" | "connection" | "model" | "ticket" | "stream"; label: string; tokens: number; key: string | null }[];
};
export type Insights = {
  scope: string;
  range: Range;
  since: number;
  until: number | null;
  /** Where the ledger starts covering every run and Radar's own sessions, when the range reached before it: the page
   *  starts there instead (`since` is it) and says so. Null when the range is all covered. */
  coverage: number | null;
  generatedAt: number;
  totals: Totals;
  unattributed: UnattributedShare;
  composition: { parts: Slice[]; classes: Slice[] };
  categories: CategoryBreakdown;
  timing: TimeSlice[];
  time: TimeStats;
  byDay: DayRow[];
  heatmap: { day: string; tokens: number; requests: number; runs: number }[];
  roles: RoleRow[];
  rankings: {
    stream: RankRow[];
    repo: RankRow[];
    role: RankRow[];
    config: RankRow[];
    machine: RankRow[];
    tool: ToolRow[];
    program: ToolRow[];
    section: SectionRow[];
    rules: { key: string; runs: number; tokens: number; avgTokens: number; avgItems: number | null }[];
    slowest: ToolRow[];
    /** Skills loaded on demand (a skill's file read, a skill tool), and the skills section every prompt carries. */
    skill: SkillRow[];
    skillsSection: { runs: number; tokens: number };
  };
  waste: Waste;
  runs: RunSummary[];
  run: RunDetail | null;
  /** What the ledger doesn't record (yet), for the cards to say rather than guess. */
  gaps: string[];
};

const n = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0)) || 0;

// ------------------------------------------------------------------------------------------------- the fold
export function insights(db: Db, s: InsightScope, o: { now?: number } = {}): Insights {
  const now = o.now ?? nowMs();
  const asked = window(s, now);
  // A window reaching before the ledger covers everything starts where it does (a run, a session or a ticket reads
  // all of its own): comparing the lead's fortnight with a few days of workers is how Radar looked like most of it.
  const own = Boolean(s.run || s.session || s.ticket);
  const cov = own ? { since: asked.since, coverage: null } : coveredSince(db, asked.since);
  const win: Window = { since: cov.since, until: asked.until };
  const w = where(s, win);
  const totals = totalsOf(db, w);
  const sessions = foldSessions(db, w);
  const composition = compositionOf(totals, sessions);
  const timing = timingOf(db, w, totals);
  const runs = runList(db, w);
  const single = s.run ? s.run : runs.length === 1 && s.ticket ? `${runs[0]?.ticket}#${runs[0]?.epoch}` : null;
  const categories = categoriesOf(db, w, totals, sessions);
  const gaps: string[] = [];
  if (cov.coverage != null)
    gaps.push(
      `the ledger covers every run and Radar's own sessions from ${dayKey(cov.coverage)}: this range starts there, so nothing before it is set against a part of what happened`,
    );
  if (totals.requests && totals.ttftKnown < totals.requests)
    gaps.push(
      `time to first token is missing for ${totals.requests - totals.ttftKnown} of ${totals.requests} requests (a harness that doesn't report it)`,
    );
  if (totals.tokens && categories.covered < 0.999)
    gaps.push(
      `${pct(1 - categories.covered)} of the tokens are from requests recorded before the ledger split them by category, or from a harness that doesn't say what its windows held: those are split by the older carry-forward (harness prompt as System prompt, Radar's sections as Injected context)`,
    );
  if (totals.tokens && !categories.split)
    gaps.push(
      "System prompt and Tool schemas are one segment here: the harness didn't report its prompt and tool list (Claude Code's prompt snapshot), so the two can't be told apart",
    );
  gaps.push(
    "Radar's own sessions are in the ledger on Claude Code (its transcript) and Grok Build (its per-turn usage report), folded every few minutes; on pi or Codex they aren't recorded yet",
  );
  gaps.push(
    "runs on a harness with no per-request report (pi, Codex) are one summary row each: their tokens and time are exact, their requests and windows aren't split",
  );
  gaps.push("rules are recorded as one section per run, not one row per rule: the rules ranking shows the section, not each rule");
  gaps.push("setup steps (install, checkout) aren't timed in the ledger: slowest steps lists the programs agents ran");
  gaps.push(
    "generation time is split into reasoning, answers and tool arguments by their share of each request's output tokens (≈): the transcript has blocks, not token timings",
  );
  return {
    scope: scopeText(s),
    range: s.range,
    since: win.since,
    until: win.until,
    coverage: cov.coverage,
    generatedAt: now,
    totals,
    unattributed: unattributedOf(db, w),
    composition,
    categories,
    timing,
    time: timeStats(db, w, totals),
    byDay: byDay(db, w, win.since, win.until ?? now, now),
    heatmap: heatmap(db, s, now),
    roles: rolesOf(db, s, win, w),
    rankings: {
      stream: rank(db, w, "stream"),
      repo: rank(db, w, "repo"),
      role: rank(db, w, "role"),
      config: rank(db, w, "config"),
      machine: rank(db, w, "machine"),
      tool: tools(db, w, "tool"),
      program: tools(db, withProgram(w), "program"),
      section: sections(db, s, win),
      rules: rules(db, s, win),
      slowest: tools(db, withProgram(w), "program", "ms").slice(0, 10),
      skill: skills(db, w),
      skillsSection: skillsSection(db, s, win),
    },
    waste: waste(db, w, totals.tokens),
    runs: runs.slice(0, 200),
    run: single ? runDetail(db, { run: single }, sessions) : s.session ? runDetail(db, { session: s.session }, sessions) : null,
    gaps,
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

// ------------------------------------------------------------------------------------------------- categories
const catsOf = (r: Record<string, unknown>): Cats => Object.fromEntries(CATEGORIES.map((k) => [k, n(r[k])])) as Cats;

/** Every token in scope by category: what the windows held (c_*, ≈) and what was generated (o_*: reasoning exact when
 *  counted, answers and tool-call arguments ≈). Requests from before the split fall back to the carry-forward fold. */
function categoriesOf(db: Db, w: Where, t: Totals, sessions: Map<string, SessionFold>): CategoryBreakdown {
  const split = categorySplitTotals(db, w);
  const o = outputSplitTotals(db, w);
  const window = catsOf(split);
  // The rest, from the older fold: the harness's part as System prompt, Radar's sections as Injected context.
  const legacy = zeroCats();
  for (const f of sessions.values()) {
    legacy.system += f.legacy.harness;
    legacy.injected += f.legacy.prompt + f.legacy.rules + f.legacy.memory;
    legacy.tools += f.legacy.tools;
    legacy.answers += f.legacy.answers;
    legacy.user += f.legacy.other;
  }
  const windowAll = t.input + t.cacheRead + t.cacheWrite;
  // Round the legacy part so the window adds up to every request's context exactly.
  const legacyTarget = Math.max(0, windowAll - n(split.context));
  const legacyCats = anchor(legacy, legacyTarget);
  if (legacyTarget > 0 && sumCats(legacyCats) === 0) legacyCats.system = legacyTarget;
  for (const k of CATEGORIES) window[k] += legacyCats[k];
  const output = {
    reasoning: n(o.reasoning),
    calls: n(o.calls),
    answers: Math.max(0, n(o.split) - n(o.reasoning) - n(o.calls)) + Math.max(0, n(o.output) - n(o.split)),
  };
  const all: Cats = {
    ...window,
    reasoning: window.reasoning + output.reasoning,
    answers: window.answers + output.answers,
    tools: window.tools + output.calls,
  };
  return {
    slices: CATEGORIES.map((k) => ({
      key: k,
      label: CATEGORY_LABEL[k],
      tokens: all[k],
      estimated: !(k === "reasoning" && output.reasoning > 0 && window.reasoning === 0),
    })),
    window,
    output,
    covered: t.tokens ? (n(split.context) + n(o.split)) / t.tokens : 1,
    split: n(split.schemas) > 0,
  };
}

// ------------------------------------------------------------------------------------------------- time
const TIME_LABEL: Record<TimeKey, string> = {
  ttft: "TTFT",
  reasoning: "Reasoning",
  answers: "Answers",
  toolArgs: "Tool args",
  toolRuns: "Tool runs",
  overhead: "Overhead",
};

/** Active time as dsh-context draws it: waiting for the first token, generating (reasoning, answers, tool arguments:
 *  each request's generating time split by its output's shares, ≈), tools running, and the rest. TPS: output tokens
 *  per second of generating, over requests whose rate is plausible (≤ 1000 tok/s: dsh's bound). */
function timeStats(db: Db, w: Where, t: Totals): TimeStats {
  const r = generationTotals(db, w);
  const toolRuns = t.toolMs;
  const genMs = n(r.gen);
  const reasoning = Math.round(n(r.reasoning));
  const calls = Math.round(n(r.calls));
  const answers = Math.max(0, genMs - reasoning - calls);
  const ttft = t.ttftKnown ? t.ttftMs : 0;
  const slices: TimeStat[] = [
    { key: "ttft", label: TIME_LABEL.ttft, ms: ttft, count: t.ttftKnown, unit: "calls", estimated: false },
    { key: "reasoning", label: TIME_LABEL.reasoning, ms: reasoning, count: n(r.rBlocks), unit: "requests", estimated: true },
    { key: "answers", label: TIME_LABEL.answers, ms: answers, count: n(r.aBlocks), unit: "requests", estimated: true },
    { key: "toolArgs", label: TIME_LABEL.toolArgs, ms: calls, count: t.tools, unit: "calls", estimated: true },
    { key: "toolRuns", label: TIME_LABEL.toolRuns, ms: toolRuns, count: t.tools, unit: "runs", estimated: false },
    {
      key: "overhead",
      label: TIME_LABEL.overhead,
      ms: Math.max(0, Math.round(t.activeMs - t.modelMs - toolRuns)),
      count: 0,
      unit: "",
      estimated: true,
    },
  ];
  const fam = familyMs(db, w);
  return {
    slices,
    families: FAMILIES.map((k) => ({ key: `tool:${k}`, label: FAMILY_LABEL[k], ms: fam.get(k) ?? 0, estimated: false })).filter(
      (x) => x.ms > 0,
    ),
    tps: n(r.tpsMs) > 0 ? Math.round((n(r.tpsOut) * 1000) / n(r.tpsMs)) : null,
    generationMs: genMs,
  };
}

// ------------------------------------------------------------------------------------------------- roles

/** One row per role: what it starts with (its sessions' first requests, by category), what a run of it spends, Radar's
 *  sections in its prompt, and its costliest runs. */
function rolesOf(db: Db, s: InsightScope, win: Window, w: Where): RoleRow[] {
  const rows = roleRows(db, w);
  if (!rows.length) return [];
  const toolMs = new Map(roleToolMs(db, w).map((r) => [r.role, r.ms]));
  // Each session's first main-thread request, by category.
  const start = new Map(roleStarts(db, w).map((r) => [String(r.role), r]));
  // Radar's sections per role, averaged per compile.
  const secs = roleSections(db, where(s, win));
  // Costliest runs, five per role.
  const top = roleTopRuns(db, w);
  const costliest = new Map<string, TopRun[]>();
  for (const r of top) {
    const l = costliest.get(r.role) ?? [];
    if (l.length < 5) l.push({ ...r, tokens: n(r.tokens), requests: n(r.requests) });
    costliest.set(r.role, l);
  }
  return rows.map((r) => {
    const role = String(r.role);
    const st = start.get(role);
    const splitRuns = n(r.splitRuns);
    const total = catsOf(r);
    const perRun = splitRuns
      ? (Object.fromEntries(
          CATEGORIES.map((k) => [
            k,
            Math.round(
              (total[k] +
                (k === "reasoning"
                  ? n(r.outReasoning)
                  : k === "tools"
                    ? n(r.outCalls)
                    : k === "answers"
                      ? Math.max(0, n(r.outSplit) - n(r.outReasoning) - n(r.outCalls))
                      : 0)) /
                splitRuns,
            ),
          ]),
        ) as Cats)
      : null;
    return {
      role,
      runs: n(r.runs),
      sessions: n(r.sessions),
      requests: n(r.requests),
      tokens: n(r.tokens),
      avgTokens: n(r.runs) ? Math.round(n(r.tokens) / n(r.runs)) : 0,
      modelMs: n(r.modelMs),
      toolMs: toolMs.get(role) ?? 0,
      start: st ? (Object.fromEntries(CATEGORIES.map((c) => [c, Math.round(n(st[c]))])) as Cats) : null,
      startContext: st ? Math.round(n(st.context)) : 0,
      perRun,
      sections: secs
        .filter((x) => x.role === role)
        .map((x) => ({ key: x.key, avgTokens: Math.round(x.t) }))
        .sort((a, b) => b.avgTokens - a.avgTokens),
      costliest: costliest.get(role) ?? [],
    };
  });
}

/** Skills loaded on demand, by name: how often, in how many runs, and what their files put in the window (≈). */
function skills(db: Db, w: Where): SkillRow[] {
  return skillRows(db, w).map((r) => ({ ...r, loads: n(r.loads), runs: n(r.runs), tokens: n(r.tokens), failed: n(r.failed) }));
}
function skillsSection(db: Db, s: InsightScope, win: Window): { runs: number; tokens: number } {
  const r = skillsSectionTotals(db, where(s, win));
  return { runs: n(r.runs), tokens: n(r.tokens) };
}

/** The runs that cost most in a scope (a ticket's run, or one of Radar's sessions): /api/insights/runs. */
export function topRuns(db: Db, s: InsightScope, o: { now?: number; limit?: number } = {}): TopRun[] {
  const w = where(s, window(s, o.now ?? nowMs()));
  // A run's role, kind and configuration are its worker's, not the review gate's.
  return topRunRows(db, w, Math.min(50, Math.max(1, o.limit ?? 5))).map((r) => ({ ...r, tokens: n(r.tokens), requests: n(r.requests) }));
}

const UNATTRIBUTED_LABEL: Record<UnattributedShare["fields"][number]["field"], string> = {
  role: "no role",
  config: "no configuration",
  connection: "no connection",
  model: "no model",
  ticket: "a ticket's run naming no ticket",
  stream: "no ticket, so no workstream",
};
/** Tokens in scope on rows Radar couldn't pin, by field (unattributedTotals). */
function unattributedOf(db: Db, w: Where): UnattributedShare {
  const u = unattributedTotals(db, w);
  const filterable = new Set(["role", "config", "connection", "model", "stream"]);
  const fields = (["role", "config", "connection", "model", "ticket", "stream"] as const).map((field) => ({
    field,
    label: UNATTRIBUTED_LABEL[field],
    tokens: n(u[field]),
    key: filterable.has(field) ? `${field}:${UNATTRIBUTED}` : null,
  }));
  return { tokens: n(u.any), share: n(u.tokens) ? n(u.any) / n(u.tokens) : null, fields };
}

function totalsOf(db: Db, w: Where): Totals {
  const r = requestTotals(db, w);
  const active = n(activeMs(db, w));
  const t = toolTotals(db, w);
  const finished = n(finishedTickets(db, w));
  // Cost: the `usage` table's, per run, for the sessions in scope (Radar's own interactive sessions have no price).
  const cost = costTotals(db, w);
  const input = n(r.input),
    cacheRead = n(r.cacheRead),
    cacheWrite = n(r.cacheWrite),
    output = n(r.output);
  const tokens = input + cacheRead + cacheWrite + output;
  const read = input + cacheRead + cacheWrite;
  return {
    input,
    cacheRead,
    cacheWrite,
    output,
    tokens,
    fresh: input + cacheWrite + output,
    requests: n(r.requests),
    runs: n(r.runs),
    sessions: n(r.sessions),
    tickets: n(r.tickets),
    finished,
    cacheHit: read ? cacheRead / read : null,
    tokensPerFinished: finished ? Math.round(tokens / finished) : null,
    activeMs: Math.round(active),
    modelMs: n(r.modelMs),
    ttftMs: n(r.ttftMs),
    ttftKnown: n(r.ttftKnown),
    tools: n(t.calls),
    toolsFailed: n(t.failed),
    toolMs: n(t.ms),
    msPerFinished: finished ? Math.round(active / finished) : null,
    maxContext: n(r.maxContext),
    costUsd: n(cost.usd),
    pricedRuns: n(cost.priced),
    usageRuns: n(cost.runs),
  };
}

// What each request's window held, estimated by carrying things forward within a session (dsh's "exact totals,
// estimated shares"): the first request's context is the starting context (Radar's sections, from run_context, and
// the harness's own system prompt and tool schemas, the rest of it); each tool call's arguments and result, and each
// answer, stay in every later request until a compaction; whatever's left is "other" (messages, a compaction's summary).
// The estimates never exceed what the provider reported: they're scaled down to fit.
type Held = { harness: number; prompt: number; rules: number; memory: number; tools: number; answers: number; other: number };
/** `legacy`: what the requests without a category split (c_* null) held, for the categories' fallback. */
type SessionFold = { held: Held; perRequest: Map<number, Held>; legacy: Held };
const PART_LABEL: Record<keyof Held, string> = {
  harness: "Harness system prompt and tool schemas",
  prompt: "Radar's prompt (soul, role, brief…)",
  rules: "Rules",
  memory: "Memory",
  tools: "Tool calls and results",
  answers: "The agent's earlier answers",
  other: "Other (messages, summaries)",
};
const zero = (): Held => ({ harness: 0, prompt: 0, rules: 0, memory: 0, tools: 0, answers: 0, other: 0 });

function foldSessions(db: Db, w: Where): Map<string, SessionFold> {
  const reqs = foldRequests(db, w);
  const out = new Map<string, SessionFold>();
  if (!reqs.length) return out;
  // Tool calls by the request that asked for them, per thread of a session.
  const toolsBy = new Map<string, number>();
  for (const t of foldToolTokens(db, w))
    if (t.request_seq != null)
      toolsBy.set(
        `${t.session}|${t.parent_tool ?? ""}|${t.request_seq}`,
        (toolsBy.get(`${t.session}|${t.parent_tool ?? ""}|${t.request_seq}`) ?? 0) + t.t,
      );
  // Radar's sections per run and role (a gate's reviewers compile their own), averaged over the times it compiled.
  const sec = new Map<string, { prompt: number; rules: number; memory: number }>();
  const tickets = [...new Set(reqs.map((r) => r.ticket).filter(Boolean))] as string[];
  for (let i = 0; i < tickets.length; i += 400) {
    const chunk = tickets.slice(i, i + 400);
    for (const r of runSectionsFor(db, chunk)) {
      const k = `${r.ticket}#${r.epoch}#${r.role}`;
      const v = sec.get(k) ?? { prompt: 0, rules: 0, memory: 0 };
      if (r.section === "rules") v.rules += r.t;
      else if (r.section === "memory") v.memory += r.t;
      else v.prompt += r.t;
      sec.set(k, v);
    }
  }
  let i = 0;
  while (i < reqs.length) {
    const session = reqs[i]?.session as string;
    const fold: SessionFold = { held: zero(), perRequest: new Map(), legacy: zero() };
    // Each thread (the main one, and each subagent's) carries its own context.
    const threads = new Map<string, { start: Held | null; tools: number; answers: number }>();
    for (; i < reqs.length && reqs[i]?.session === session; i++) {
      const r = reqs[i] as (typeof reqs)[number];
      const tk = r.parent_tool ?? "";
      let th = threads.get(tk);
      if (!th) threads.set(tk, (th = { start: null, tools: 0, answers: 0 }));
      if (r.compacted) {
        th.tools = 0;
        th.answers = 0;
      }
      if (!th.start) {
        const s0 = r.parent_tool
          ? { prompt: 0, rules: 0, memory: 0 }
          : (sec.get(`${r.ticket}#${r.epoch}#${r.role}`) ?? { prompt: 0, rules: 0, memory: 0 });
        const radar = s0.prompt + s0.rules + s0.memory;
        const scale = radar > r.context ? r.context / radar : 1;
        th.start = {
          ...zero(),
          prompt: s0.prompt * scale,
          rules: s0.rules * scale,
          memory: s0.memory * scale,
          harness: Math.max(0, r.context - radar),
        };
      }
      const h: Held = { ...th.start };
      const startSum = h.harness + h.prompt + h.rules + h.memory;
      if (startSum > r.context) for (const k of ["harness", "prompt", "rules", "memory"] as const) h[k] *= r.context / startSum;
      const room = Math.max(0, r.context - Math.min(startSum, r.context));
      const carried = th.tools + th.answers;
      const fit = carried > room ? room / carried : 1;
      h.tools = th.tools * fit;
      h.answers = th.answers * fit;
      h.other = Math.max(0, room - h.tools - h.answers);
      fold.perRequest.set(r.seq, h);
      for (const k of Object.keys(h) as (keyof Held)[]) fold.held[k] += h[k];
      if (r.legacy) for (const k of Object.keys(h) as (keyof Held)[]) fold.legacy[k] += h[k];
      th.tools += toolsBy.get(`${session}|${tk}|${r.seq}`) ?? 0;
      th.answers += r.output;
    }
    out.set(session, fold);
  }
  return out;
}

function compositionOf(t: Totals, sessions: Map<string, SessionFold>): Insights["composition"] {
  const held = zero();
  for (const f of sessions.values()) for (const k of Object.keys(held) as (keyof Held)[]) held[k] += f.held[k];
  const parts: Slice[] = (Object.keys(held) as (keyof Held)[]).map((k) => ({
    key: k,
    label: PART_LABEL[k],
    tokens: Math.round(held[k]),
    estimated: true,
  }));
  parts.push({ key: "output", label: "Output (generated)", tokens: t.output, estimated: false });
  return {
    parts: parts.filter((p) => p.tokens > 0),
    classes: [
      { key: "cacheRead", label: "Cache read", tokens: t.cacheRead, estimated: false },
      { key: "cacheWrite", label: "Cache write", tokens: t.cacheWrite, estimated: false },
      { key: "input", label: "Fresh input", tokens: t.input, estimated: false },
      { key: "output", label: "Output", tokens: t.output, estimated: false },
    ],
  };
}

/** A tool, by what it does: each harness names its tools its own way (Bash, shell, exec_command), the kinds are few. */
export function toolFamily(tool: string): "shell" | "subagents" | "reading" | "editing" | "other" {
  const t = tool.toLowerCase();
  if (/^(bash|shell|exec_command|local_shell|run_terminal_cmd|run_terminal_command)$/.test(t)) return "shell";
  if (/^(agent|task)$/.test(t)) return "subagents";
  if (/^(read|grep|glob|ls|view|list_dir|find|search|read_file)$/.test(t)) return "reading";
  if (/^(edit|write|multiedit|notebookedit|apply_patch|str_replace|create_file|edit_file)$/.test(t)) return "editing";
  return "other";
}
const FAMILY_LABEL = {
  shell: "Shell commands",
  subagents: "Subagents",
  reading: "Reading and searching",
  editing: "Editing files",
  other: "Other tools",
} as const;
type Family = keyof typeof FAMILY_LABEL;
const FAMILIES = Object.keys(FAMILY_LABEL) as Family[];

/** Main-thread tool time in scope, by family. */
function familyMs(db: Db, w: Where): Map<Family, number> {
  const byTool = toolMsByTool(db, w);
  const fam = new Map<Family, number>();
  for (const x of byTool) fam.set(toolFamily(x.key), (fam.get(toolFamily(x.key)) ?? 0) + x.ms);
  return fam;
}

/** Active time as model (waiting for the first token, then generating), tools by what they do, and the rest (overhead). */
function timingOf(db: Db, w: Where, t: Totals): TimeSlice[] {
  const fam = familyMs(db, w);
  const tools = [...fam.values()].reduce((a, b) => a + b, 0);
  const ttft = t.ttftKnown ? t.ttftMs : 0;
  const out: TimeSlice[] = [
    ...(ttft ? [{ key: "ttft", label: "Waiting for the first token", ms: ttft, estimated: false }] : []),
    { key: "model", label: ttft ? "Generating" : "Model", ms: Math.max(0, t.modelMs - ttft), estimated: false },
    ...FAMILIES.map((k) => ({ key: `tool:${k}`, label: FAMILY_LABEL[k], ms: fam.get(k) ?? 0, estimated: false })),
    // Overhead: what's left of the wall time. Parallel tool calls can add up to more than the wall; then there's none.
    { key: "overhead", label: "Overhead (between calls)", ms: Math.max(0, Math.round(t.activeMs - t.modelMs - tools)), estimated: true },
  ];
  return out.filter((x) => x.ms > 0);
}

function byDay(db: Db, w: Where, since: number, until: number, now: number): DayRow[] {
  const rows = dayRows(db, w);
  const got = new Map(rows.map((r) => [r.day, r]));
  // Every day in the window, so a quiet day shows as one; for "all", from the first day with rows.
  const first = since > 0 ? since : rows[0] ? dayStart(rows[0].day) : midnight(now);
  const out: DayRow[] = [];
  for (let d = midnight(first); d < Math.min(until, now + 1) && out.length < 400; d = midnight(d, 1)) {
    const k = dayKey(d);
    const r = got.get(k);
    const c = { input: n(r?.input), cacheRead: n(r?.cacheRead), cacheWrite: n(r?.cacheWrite), output: n(r?.output) };
    out.push({
      day: k,
      ...c,
      tokens: c.input + c.cacheRead + c.cacheWrite + c.output,
      fresh: c.input + c.cacheWrite + c.output,
      requests: n(r?.requests),
    });
  }
  return out;
}

/** Tokens per day over the last eight weeks, whatever the range (the other filters still apply). */
function heatmap(db: Db, s: InsightScope, now: number): Insights["heatmap"] {
  const since = midnight(now, -55);
  const w = where({ ...s, day: undefined }, { since, until: null });
  const rows = heatmapRows(db, w);
  const got = new Map(rows.map((r) => [r.day, r]));
  const out: Insights["heatmap"] = [];
  for (let d = since, i = 0; i < 56; i++, d = midnight(d, 1)) {
    const k = dayKey(d);
    out.push({ day: k, tokens: n(got.get(k)?.tokens), requests: n(got.get(k)?.requests), runs: n(got.get(k)?.runs) });
  }
  return out;
}

function rank(db: Db, w: Where, by: RankBy): RankRow[] {
  const rows = rankRows(db, w, by);
  const toolMs = new Map(rankToolMs(db, w, by).map((r) => [r.key, r.ms]));
  const finished = new Map(rankFinished(db, w, by).map((r) => [r.key, r.n]));
  return rows.map((r) => {
    const f = finished.get(r.key) ?? 0;
    return { ...r, toolMs: toolMs.get(r.key) ?? 0, finished: f, perFinished: f ? Math.round(r.tokens / f) : null };
  });
}

function tools(db: Db, w: Where, key: "tool" | "program", order: "tokens" | "ms" = "tokens"): ToolRow[] {
  return toolRanking(db, w, key, order);
}

/** run_context carries the same tags (no session): its rows are when each run compiled. */
const contextWhere = (s: InsightScope, win: Window): Where => where(s, win);
function sections(db: Db, s: InsightScope, win: Window): SectionRow[] {
  return sectionRanking(db, contextWhere(s, win));
}
/** The rules section by the scope a rule is usually written for (the repo), then the role: where rules cost most. */
function rules(db: Db, s: InsightScope, win: Window): Insights["rankings"]["rules"] {
  return rulesRanking(db, contextWhere(s, win));
}

function runList(db: Db, w: Where): RunSummary[] {
  const rows = runRows(db, w);
  return rows.map((r) => ({ ...r, kind: r.kind ?? "gate" }));
}

// ------------------------------------------------------------------------------------------------- one run
type Ev = { seq: number; at: number; actor: string; kind: string; p: Record<string, unknown> };
const evs = (db: Db, ticket: string, kinds: string[]): Ev[] =>
  ticketEvents(db, ticket, kinds).map((e) => {
    let p: Record<string, unknown> = {};
    try {
      p = JSON.parse(e.payload) as Record<string, unknown>;
    } catch {}
    return { seq: e.seq, at: e.at, actor: e.actor, kind: e.kind, p };
  });

/** A run's claim, from its `claimed` event to the next claim of the ticket (or now): events in it are the run's. */
function claimWindow(claims: Ev[], epoch: number): { from: number; to: number; seq: number; toSeq: number } | null {
  const i = claims.findIndex((c) => c.kind === "claimed" && n(c.p.epoch) === epoch);
  if (i < 0) return null;
  const next = claims.slice(i + 1).find((c) => c.kind === "claimed");
  return {
    from: claims[i]?.at as number,
    to: next?.at ?? Number.MAX_SAFE_INTEGER,
    seq: claims[i]?.seq as number,
    toSeq: next?.seq ?? Number.MAX_SAFE_INTEGER,
  };
}

/** Where the harness compacts for this configuration: its adapter's word, else the fullest window the ledger saw on the
 *  same configuration right before a compaction. */
function compactPoint(db: Db, config: string | null, window: number | null): { at: number | null; source: RunDetail["compactSource"] } {
  if (!config || !window) return { at: null, source: null };
  try {
    const at = adapterOf(parseRoute(config).harness)?.autoCompact?.(window) ?? null;
    if (at && at < window) return { at, source: "harness" };
  } catch {}
  const at = config.lastIndexOf("@");
  const [cfg, effort] = at > 0 ? [config.slice(0, at), config.slice(at + 1)] : [config, null];
  const r = { ctx: compactedContextMax(db, cfg, effort) };
  return r.ctx && r.ctx < window ? { at: r.ctx, source: "observed" } : { at: null, source: null };
}

function runDetail(db: Db, which: { run: string } | { session: string }, sessions: Map<string, SessionFold>): RunDetail | null {
  const [ticket, e] = "run" in which ? (which.run.split("#") as [string, string]) : [null, null];
  const epoch = e == null ? null : Number(e);
  const filter = ticket ? { ticket, epoch: epoch as number } : { session: (which as { session: string }).session };
  const rows = runRequests(db, filter);
  if (!rows.length) return null;
  const requests: RunRequest[] = rows.map((r) => ({
    seq: n(r.seq),
    session: String(r.session),
    role: (r.role as string) ?? null,
    kind: (r.kind as string) ?? null,
    sub: r.parent_tool != null,
    at: n(r.at),
    ms: r.ms == null ? null : n(r.ms),
    ttftMs: r.ttft_ms == null ? null : n(r.ttft_ms),
    input: n(r.input),
    cacheRead: n(r.cache_read),
    cacheWrite: n(r.cache_write),
    output: n(r.output),
    context: n(r.context),
    tools: n(r.tools),
    compacted: n(r.compacted) === 1,
    cats: r.c_system == null ? null : (Object.fromEntries(CATEGORIES.map((k) => [k, n(r[CAT_COL[k]])])) as Cats),
    out:
      r.o_reasoning == null
        ? null
        : { reasoning: n(r.o_reasoning), calls: n(r.o_calls), answers: Math.max(0, n(r.output) - n(r.o_reasoning) - n(r.o_calls)) },
  }));
  // The worker's own thread: the session with the most main-thread requests that isn't the gate's.
  const count = new Map<string, number>();
  for (const r of requests) if (!r.sub && r.kind !== "gate") count.set(r.session, (count.get(r.session) ?? 0) + 1);
  const main = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? requests[0]?.session;
  const mainRows = rows.filter((r) => r.session === main && r.parent_tool == null);
  const lead = (mainRows[0] ?? rows[0]) as Record<string, unknown>;
  const config = lead.config ? `${lead.config}${lead.effort ? `@${lead.effort}` : ""}` : null;
  let info: { context: number | null } = { context: null };
  try {
    if (config) info = modelInfo(parseRoute(config));
  } catch {}
  const mine = requests.filter((r) => r.session === main && !r.sub);
  const last = mine.at(-1) ?? null;
  const held = last ? (sessions.get(last.session)?.perRequest.get(last.seq) ?? null) : null;
  const all = ticket ? evs(db, ticket, ["claimed", "released", "gate", "pr_round", "handback_pending"]) : [];
  const cw = epoch != null ? claimWindow(all, epoch) : null;
  const inRun = (x: Ev) => (cw ? x.seq > cw.seq && x.seq < cw.toSeq : x.at >= (requests[0]?.at ?? 0));
  const released = all.find((x) => x.kind === "released" && n(x.p.epoch) === epoch) ?? null;
  const toolRows = runToolRows(db, filter);
  const runTools: RunTool[] = toolRows.map((t) => ({
    seq: t.request_seq == null ? null : n(t.request_seq),
    session: String(t.session),
    sub: t.parent_tool != null,
    at: n(t.at),
    ms: t.ms == null ? null : n(t.ms),
    tool: String(t.tool),
    program: (t.program as string) ?? null,
    ok: t.ok == null ? null : n(t.ok) === 1,
    tokens: n(t.tokens),
    skill: (t.skill as string) ?? null,
  }));
  const secRows = ticket ? runSections(db, ticket, epoch, (lead.role as string | null) ?? null) : sessionSections(db, main ?? "");
  const compact = compactPoint(db, config, info.context ?? null);

  const markers: Marker[] = [];
  for (const r of mine) if (r.compacted) markers.push({ at: r.at, seq: r.seq, kind: "compaction", label: "compacted" });
  for (const x of all.filter((y) => y.kind === "pr_round" && inRun(y)))
    markers.push({
      at: x.at,
      seq: null,
      kind: "round",
      label: `round ${x.p.round ?? ""} on ${String(x.p.pr ?? "the PR")}${Array.isArray(x.p.items) ? ` (${x.p.items.length} finding${x.p.items.length === 1 ? "" : "s"})` : ""}`,
    });
  const firstGate = requests.find((r) => r.kind === "gate");
  const gates = all.filter((y) => y.kind === "gate" && inRun(y));
  if (firstGate || gates.length) {
    const g = gates.at(-1);
    const blocking = g ? n(g.p.blocking) : 0;
    markers.push({
      at: firstGate?.at ?? g?.at ?? 0,
      seq: firstGate?.seq ?? null,
      kind: "review",
      label: g
        ? `review gate: ${String(g.p.status ?? "ran")}${blocking ? `, ${blocking} blocking finding${blocking === 1 ? "" : "s"}` : ""}`
        : "review gate",
    });
  }
  let jump: { at: number; seq: number; d: number } | null = null;
  for (let i = 1; i < mine.length; i++) {
    const d = (mine[i]?.context ?? 0) - (mine[i - 1]?.context ?? 0);
    if (!mine[i]?.compacted && (!jump || d > jump.d)) jump = { at: mine[i]?.at as number, seq: mine[i]?.seq as number, d };
  }
  if (jump && jump.d > 0)
    markers.push({ at: jump.at, seq: jump.seq, kind: "jump", label: `biggest jump: +${jump.d.toLocaleString("en")} tokens` });
  // Each skill the worker's own thread loaded, the first time.
  const seen = new Set<string>();
  for (const t of runTools)
    if (t.skill && !t.sub && t.session === main && !seen.has(t.skill)) {
      seen.add(t.skill);
      markers.push({ at: t.at, seq: t.seq, kind: "skill", label: `loaded the ${t.skill} skill` });
    }

  // The wall clock as one strip: setup before the first request, then model calls and tool runs of the worker's own
  // thread, the review gate's sessions, and the gaps between (overhead).
  const tools = runTools.filter((t) => t.session === main && !t.sub);
  const strip: Strip = [];
  const start = requests[0]?.at ?? 0;
  if (cw && cw.from < start && start - cw.from < 6 * 3_600_000)
    strip.push({ kind: "setup", start: cw.from, end: start, label: "setup (claim to first request)" });
  for (const r of mine) if (r.ms) strip.push({ kind: "model", start: r.at, end: r.at + r.ms, label: `request ${r.seq}` });
  for (const t of tools)
    if (t.ms) strip.push({ kind: "tool", start: t.at, end: t.at + t.ms, label: t.program ? `${t.tool}: ${t.program}` : t.tool });
  const gateRows = requests.filter((r) => r.kind === "gate" && !r.sub);
  if (gateRows.length)
    strip.push({
      kind: "gate",
      start: gateRows[0]?.at as number,
      end: Math.max(...gateRows.map((r) => r.at + (r.ms ?? 0))),
      label: "review gate",
    });
  strip.sort((a, b) => a.start - b.start);
  const ended = Math.max(...requests.map((r) => r.at + (r.ms ?? 0)));
  return {
    ticket,
    epoch,
    session: ticket ? null : (main ?? null),
    kind: String(lead.kind ?? "run"),
    role: (lead.role as string) ?? null,
    config,
    model: (lead.model as string) ?? null,
    started: start,
    ended,
    claimedAt: cw?.from ?? null,
    releasedAt: released?.at ?? null,
    window: info.context ?? null,
    compactAt: compact.at,
    compactSource: compact.source,
    current: last
      ? {
          context: last.context,
          classes: { input: last.input, cacheRead: last.cacheRead, cacheWrite: last.cacheWrite, output: last.output },
          parts: held
            ? (Object.keys(held) as (keyof Held)[])
                .map((k) => ({ key: k, label: PART_LABEL[k], tokens: Math.round(held[k]), estimated: true }))
                .filter((p) => p.tokens > 0)
            : [],
          cats: last.cats,
        }
      : null,
    sections: secRows.map((s) => ({ key: s.key, tokens: Math.round(s.t) })),
    requests,
    tools: runTools,
    markers: markers.sort((a, b) => a.at - b.at),
    strip,
  };
}

// ------------------------------------------------------------------------------------------------- waste (7e)
/** Spend on runs that bought nothing, from what the ledger and the event log already hold. Each run counts once, under
 *  the first reason that fits:
 *   reaped     its agent handed back, then the conductor reaped it for an expired lease (the work was thrown away);
 *   infra      it ended on an infrastructure failure: the agent down (a usage limit, a lost login), the worker gone
 *              (lease expired), or its checkout lost (a lease step failed) — the retry pays for it again;
 *   rerun      a PR round that pushed nothing and only re-ran checks (what a round on a cancelled check did);
 *   nocommits  a PR round that pushed no commits. */
function waste(db: Db, w: Where, total: number): Waste {
  const runs = wasteRuns(db, w);
  const byTicket = new Map<string, Ev[]>();
  const tickets = [...new Set(runs.map((r) => r.ticket))];
  const kinds = ["claimed", "released", "handback_pending", "pr_round", "pr_pushed", "pushed", "pr_rerun"];
  for (let i = 0; i < tickets.length; i += 400) {
    const chunk = tickets.slice(i, i + 400);
    for (const e of eventsForTickets(db, chunk, kinds)) {
      let p: Record<string, unknown> = {};
      try {
        p = JSON.parse(e.payload) as Record<string, unknown>;
      } catch {}
      const l = byTicket.get(e.ticket) ?? [];
      l.push({ seq: e.seq, at: e.at, actor: e.actor, kind: e.kind, p });
      byTicket.set(e.ticket, l);
    }
  }
  const out: WasteRun[] = [];
  for (const r of runs) {
    const all = byTicket.get(r.ticket) ?? [];
    const cw = claimWindow(all, r.epoch);
    const inRun = (x: Ev) => (cw ? x.seq > cw.seq && x.seq < cw.toSeq : false);
    const rel = all.find((x) => x.kind === "released" && n(x.p.epoch) === r.epoch);
    const err = typeof rel?.p.error === "string" ? rel.p.error : "";
    const handed = all.some((x) => x.kind === "handback_pending" && n(x.p.epoch) === r.epoch);
    const round = r.round === 1 || all.some((x) => x.kind === "pr_round" && inRun(x));
    const pushed = all.some((x) => (x.kind === "pr_pushed" || x.kind === "pushed") && inRun(x));
    const reran = all.some((x) => x.kind === "pr_rerun" && inRun(x));
    let reason: WasteReason | null = null;
    let why = "";
    if (rel && /lease expired/.test(err) && handed) {
      reason = "reaped";
      why = "handed back, then reaped for an expired lease";
    } else if (rel && (rel.p.agentDown === true || isAgentDown(err) || /lease expired/.test(err) || /^lease[: ]/.test(err))) {
      reason = "infra";
      why = err.slice(0, 160);
    } else if (round && cw && rel && !pushed && reran) {
      reason = "rerun";
      why = "pushed nothing; re-ran checks";
    } else if (round && cw && rel && !pushed) {
      reason = "nocommits";
      why = "pushed nothing";
    }
    if (reason) out.push({ ticket: r.ticket, epoch: r.epoch, reason, why, tokens: n(r.tokens), role: r.role, config: r.config, at: r.at });
  }
  const tokens = out.reduce((a, b) => a + b.tokens, 0);
  const reasons = (Object.keys(WASTE_LABEL) as WasteReason[]).map((reason) => {
    const rs = out.filter((x) => x.reason === reason);
    return { reason, label: WASTE_LABEL[reason], runs: rs.length, tokens: rs.reduce((a, b) => a + b.tokens, 0) };
  });
  return {
    tokens,
    share: total ? tokens / total : null,
    runs: out.length,
    reasons,
    top: out.sort((a, b) => b.tokens - a.tokens).slice(0, 25),
  };
}

/** The waste line for `radar usage --by waste`, over the same scope flags (and `--since`) as the rest of `radar usage`. */
export function wasteOf(db: Db, s: InsightScope, win: Window): Waste {
  const w = where(s, win);
  const total = n(tokenTotal(db, w));
  return waste(db, w, total);
}

/** The waste line as text: each reason, then the runs that cost most. */
export function formatWaste(w: Waste): string {
  if (!w.runs)
    return "no waste found in that scope: no run was reaped after handing back, cut short by an infrastructure failure, or a PR round that pushed nothing";
  const pad = (s: string, k: number) => (s.length > k ? `${s.slice(0, k - 1)}…` : s.padEnd(k));
  const lines = [
    `${fmtTokens(w.tokens)} tokens on ${w.runs} run${w.runs === 1 ? "" : "s"} that bought nothing${w.share != null ? ` (${(w.share * 100).toFixed(1)}% of all tokens in scope)` : ""}`,
    "",
  ];
  for (const r of w.reasons)
    if (r.runs) lines.push(`  ${pad(r.label, 42)}${fmtTokens(r.tokens).padStart(8)}  ${r.runs} run${r.runs === 1 ? "" : "s"}`);
  lines.push("", `${pad("run", 16)}${pad("role", 14)}${pad("configuration", 34)}${"tokens".padStart(8)}  why`);
  for (const r of w.top)
    lines.push(
      `${pad(`${r.ticket}#${r.epoch}`, 16)}${pad(r.role ?? "?", 14)}${pad(r.config ?? "?", 34)}${fmtTokens(r.tokens).padStart(8)}  ${r.why}`,
    );
  return lines.join("\n");
}
