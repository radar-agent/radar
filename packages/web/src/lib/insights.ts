// The Insights breakdown (src/usage/insights.ts, /api/insights?scope=…&since=…): its shape, the hook every page reads
// it through, and the colours and numbers the cards share. Colours follow the thing, never its rank: a class or a
// part keeps its --chart-* slot whatever the filter.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, qs } from "./api";

export type Range = "today" | "7d" | "30d" | "all";
export type Classes = { input: number; cacheRead: number; cacheWrite: number; output: number };
export type Totals = Classes & {
  tokens: number;
  /** Fresh tokens: input + cache writes + output. Cache reads stay apart (most of a long run, and cheap). */
  fresh: number;
  requests: number;
  runs: number;
  sessions: number;
  tickets: number;
  finished: number;
  cacheHit: number | null;
  tokensPerFinished: number | null;
  activeMs: number;
  modelMs: number;
  ttftMs: number;
  ttftKnown: number;
  tools: number;
  toolsFailed: number;
  toolMs: number;
  msPerFinished: number | null;
  maxContext: number;
  costUsd: number;
  pricedRuns: number;
  usageRuns: number;
};
/** What a window held, by category (src/usage/categories.ts), in this order everywhere. */
export const CAT_KEYS = ["system", "schemas", "injected", "skills", "user", "tools", "reasoning", "answers"] as const;
export type CatKey = (typeof CAT_KEYS)[number];
export type Cats = Record<CatKey, number>;
export type CatSlice = { key: CatKey; label: string; tokens: number; estimated: boolean };
export type CategoryBreakdown = {
  slices: CatSlice[];
  window: Cats;
  output: { reasoning: number; answers: number; calls: number };
  covered: number;
  split: boolean;
};
export type TimeKey = "ttft" | "reasoning" | "answers" | "toolArgs" | "toolRuns" | "overhead";
export type TimeStat = { key: TimeKey; label: string; ms: number; count: number; unit: string; estimated: boolean };
export type TimeStats = { slices: TimeStat[]; families: TimeSlice[]; tps: number | null; generationMs: number };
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
export type RoleRow = {
  role: string;
  runs: number;
  sessions: number;
  requests: number;
  tokens: number;
  avgTokens: number;
  modelMs: number;
  toolMs: number;
  start: Cats | null;
  startContext: number;
  perRun: Cats | null;
  sections: { key: string; avgTokens: number }[];
  costliest: TopRun[];
};
export type SkillRow = { key: string; loads: number; runs: number; tokens: number; failed: number };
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
export type Slice = { key: string; label: string; tokens: number; estimated: boolean };
export type TimeSlice = { key: string; label: string; ms: number; estimated: boolean };
export type DayRow = Classes & { day: string; tokens: number; fresh: number; requests: number };
/** The key a field Radar couldn't pin (stored NULL) groups and filters by; shown as Unattributed, greyed. */
export const UNATTRIBUTED = "(unattributed)";
export const isUnattributed = (k: string | null | undefined) => k === UNATTRIBUTED || k === "(none)";
/** Tokens on rows Radar couldn't pin: the share with no role, configuration or model, and each field's tokens (`key`:
 *  the scope that filters to them, when there is one). */
export type UnattributedShare = {
  tokens: number;
  share: number | null;
  fields: { field: "role" | "config" | "connection" | "model" | "ticket" | "stream"; label: string; tokens: number; key: string | null }[];
};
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
export type Waste = {
  tokens: number;
  share: number | null;
  runs: number;
  reasons: { reason: WasteReason; label: string; runs: number; tokens: number }[];
  top: {
    ticket: string;
    epoch: number;
    reason: WasteReason;
    why: string;
    tokens: number;
    role: string | null;
    config: string | null;
    at: number;
  }[];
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
  cats: Cats | null;
  out: { reasoning: number; answers: number; calls: number } | null;
};
export type Marker = { at: number; seq: number | null; kind: "compaction" | "round" | "review" | "jump" | "run" | "skill"; label: string };
export type StripPart = { kind: "setup" | "model" | "tool" | "gate" | "overhead"; start: number; end: number; label: string };
export type RunDetail = {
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
  window: number | null;
  compactAt: number | null;
  compactSource: "harness" | "observed" | null;
  current: { context: number; classes: Classes; parts: Slice[]; cats: Cats | null } | null;
  sections: { key: string; tokens: number }[];
  requests: RunRequest[];
  tools: RunTool[];
  markers: Marker[];
  strip: StripPart[];
};
export type Insights = {
  scope: string;
  range: Range;
  since: number;
  until: number | null;
  /** Where the ledger covers every run and Radar's own sessions, when the range reached before it: the page starts
   *  there (`since` is it). Null when the whole range is covered. */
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
    skill: SkillRow[];
    skillsSection: { runs: number; tokens: number };
  };
  waste: Waste;
  runs: RunSummary[];
  run: RunDetail | null;
  gaps: string[];
};

export const insightsPath = (scope: string, since: Range) => `/api/insights${qs({ scope, since })}`;

/** The costliest runs in a scope (a ranking row expanded): fetched only when asked. */
export function useTopRuns(scope: string | null, since: Range, limit = 5) {
  const path = scope === null ? null : `/api/insights/runs${qs({ scope, since, limit: String(limit) })}`;
  return useQuery<TopRun[]>({ queryKey: [path], queryFn: () => api<TopRun[]>(path as string), enabled: path !== null, staleTime: 20_000 });
}
/** Where a run opens: a ticket's run on its page (that run picked), one of Radar's sessions in Insights. */
export const runHref = (r: { ticket: string | null; epoch: number | null; session: string }) =>
  r.ticket
    ? `#/ticket/${encodeURIComponent(r.ticket)}?run=${r.epoch}`
    : `#/insights?since=all&scope=${encodeURIComponent(`session:${r.session}`)}`;
export const runLabel = (r: { ticket: string | null; epoch: number | null; session: string }) =>
  r.ticket ? `${r.ticket}#${r.epoch}` : `Radar · ${r.session.slice(0, 8)}`;

/** The breakdown for a scope. It keeps showing the last answer while a new one loads (no flash on a filter change), and
 *  live updates refresh it at most every half minute (lib/live.ts): the ledger only grows when a run ends. */
export function useInsights(scope: string | null, since: Range) {
  const path = scope === null ? null : insightsPath(scope, since);
  return useQuery<Insights>({
    queryKey: [path],
    queryFn: () => api<Insights>(path as string),
    enabled: path !== null,
    placeholderData: keepPreviousData,
    staleTime: 20_000,
  });
}

/** Scope strings: `stream:ui,role:coder`. */
export type ScopeMap = Record<string, string>;
export const parseScope = (s: string): ScopeMap => {
  const out: ScopeMap = {};
  for (const p of s.split(",").filter(Boolean)) {
    const i = p.indexOf(":");
    if (i > 0) out[p.slice(0, i)] = p.slice(i + 1);
  }
  return out;
};
export const scopeString = (m: ScopeMap) =>
  Object.entries(m)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}:${v}`)
    .join(",");

// ------------------------------------------------------------------------------------------------- colours
/** A series colour from the style (/theme.css's --chart-N), read directly: Tailwind drops the --color-chart-* theme
 *  variables no utility class uses, so those can't be relied on from inline styles. */
export const chart = (n: number) => `var(--chart-${n}, var(--primary))`;
/** The four token classes, in this order everywhere. */
export const CLASS_KEYS = ["cacheRead", "cacheWrite", "input", "output"] as const;
export const CLASS_LABEL: Record<(typeof CLASS_KEYS)[number], string> = {
  cacheRead: "Cache read",
  cacheWrite: "Cache write",
  input: "Fresh input",
  output: "Output",
};
export const CLASS_COLOR: Record<(typeof CLASS_KEYS)[number], string> = {
  cacheRead: chart(1),
  cacheWrite: chart(2),
  input: chart(3),
  output: chart(4),
};
/** What a window held (≈), and the generated output. */
export const PART_COLOR: Record<string, string> = {
  harness: chart(1),
  prompt: chart(2),
  rules: chart(3),
  memory: chart(4),
  tools: chart(5),
  answers: chart(6),
  other: chart(7),
  output: chart(8),
};
export const PART_SHORT: Record<string, string> = {
  harness: "Harness prompt & tools",
  prompt: "Radar's prompt",
  rules: "Rules",
  memory: "Memory",
  tools: "Tool results",
  answers: "Earlier answers",
  other: "Other",
  output: "Output",
};
/** Time: the model's two parts, tools by family, overhead. */
export const TIME_COLOR: Record<string, string> = {
  ttft: chart(1),
  model: chart(2),
  "tool:shell": chart(3),
  "tool:subagents": chart(4),
  "tool:reading": chart(5),
  "tool:editing": chart(6),
  overhead: chart(7),
  "tool:other": chart(8),
};
export const STRIP_COLOR: Record<StripPart["kind"], string> = {
  model: chart(2),
  tool: chart(3),
  gate: chart(5),
  setup: chart(7),
  overhead: "transparent",
};
/** The categories keep the palette's slots in the validated order, so neighbours in a stack stay told apart. */
export const CAT_COLOR: Record<CatKey, string> = {
  system: chart(1),
  schemas: chart(2),
  injected: chart(3),
  skills: chart(4),
  user: chart(5),
  tools: chart(6),
  reasoning: chart(7),
  answers: chart(8),
};
export const CAT_LABEL: Record<CatKey, string> = {
  system: "System prompt",
  schemas: "Tool schemas",
  injected: "Injected context",
  skills: "Skill injections",
  user: "User messages",
  tools: "Tool calls",
  reasoning: "Reasoning",
  answers: "Answers",
};
export const CAT_HINT: Record<CatKey, string> = {
  system: "The harness's own system prompt (Claude Code's, from its prompt snapshot), its reminders and MCP notes",
  schemas: "The harness's tool schemas and deferred-tool listings",
  injected: "Radar's compiled prompt (its sections), the repo's CLAUDE.md, and what Radar's hooks add mid-run",
  skills: "The skills section of Radar's prompt, and skill files read on demand",
  user: "The task (a worker's brief, acceptance, handoff) or the person's messages (Radar's own sessions), and compaction summaries",
  tools: "Tool calls: their arguments and their results",
  reasoning: "Thinking: what the window carried, and the output's thinking tokens (counted by the provider)",
  answers: "The agent's text: what the window carried, and what it wrote",
};
/** System prompt holds the tool schemas too where the harness didn't say what its tools cost. */
export const catLabel = (k: CatKey, split = true) => (k === "system" && !split ? "System prompt + tools" : CAT_LABEL[k]);
export const TIME2_COLOR: Record<TimeKey, string> = {
  ttft: chart(1),
  reasoning: chart(7),
  answers: chart(8),
  toolArgs: chart(2),
  toolRuns: chart(6),
  overhead: chart(5),
};

// ------------------------------------------------------------------------------------------------- numbers
export const fmtTokens = (n: number): string =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M`
      : n >= 1e4
        ? `${Math.round(n / 1e3)}k`
        : n >= 1e3
          ? `${(n / 1e3).toFixed(1)}k`
          : String(Math.round(n));
export const fmtExact = (n: number) => Math.round(n).toLocaleString();
export const fmtMs = (ms: number): string => {
  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(ms >= 36_000_000 ? 0 : 1)}h`;
  if (ms >= 60_000) return `${Math.round(ms / 60_000)}m`;
  if (ms >= 10_000) return `${Math.round(ms / 1000)}s`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
};
export const pct = (x: number | null | undefined, digits = 0) => (x == null || !Number.isFinite(x) ? "–" : `${(x * 100).toFixed(digits)}%`);
export const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
/** `claude/subscription/opus@high` → `opus@high`, the part that differs; the full name stays in the title. */
export const shortConfig = (c: string | null) => (c ? c.split("/").slice(2).join("/") || c : "?");
export const dayLabel = (d: string, o: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) => {
  const [y, m, dd] = d.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, dd).toLocaleDateString(undefined, o);
};
