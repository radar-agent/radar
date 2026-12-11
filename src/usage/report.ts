// Reading the usage ledger (src/usage/ledger.ts): `radar usage --by <dimension>` and /api/insights/usage. Tokens
// first, then time: the person's ranking of the measures. No dollars here: they're the `usage` table's, per run.
import type { Db } from "../data/db.ts";
import {
  isUnattributed,
  requestGroups,
  type SectionGroup,
  sectionGroups,
  type ToolGroup,
  toolGroups,
  toolMsGroups,
  usageTotals as totals,
  UNATTRIBUTED,
  type UsageScope,
} from "../data/queries/usage.ts";
import { local } from "../lib/time.ts";
import { coveredSince } from "./ledger.ts";

export type { SectionGroup, ToolGroup } from "../data/queries/usage.ts";
export { UNATTRIBUTED } from "../data/queries/usage.ts";
/** How a group's key reads: a field Radar couldn't pin is Unattributed (a repo's is "no repo"). */
export const keyText = (by: string, key: string) => (isUnattributed(key) ? (by === "repo" ? "no repo" : "Unattributed") : key);

/** Dimensions of requests (and the tool time under them), of tool calls, and of starting context. */
export const REQUEST_DIMS = [
  "role",
  "repo",
  "stream",
  "epic",
  "config",
  "connection",
  "model",
  "effort",
  "kind",
  "harness",
  "stage",
  "workflow",
  "machine",
  "ticket",
  "run",
  "day",
] as const;
export const TOOL_DIMS = ["tool", "program"] as const;
export const BY = [...REQUEST_DIMS, ...TOOL_DIMS, "section"] as const;
export type By = (typeof BY)[number];

export type Scope = UsageScope;

export type RequestGroup = {
  key: string;
  runs: number;
  requests: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  tokens: number;
  /** Fresh tokens: input + cache writes + output (cache reads, most of a long run, apart). */
  fresh: number;
  /** The largest window any request filled (input + cache), and the average. */
  maxContext: number;
  avgContext: number;
  modelMs: number;
  toolMs: number;
  tools: number;
};
/** `coverage`: where the ledger starts covering everything, when the scope's window reached before it and was moved up
 *  to it (ledgerCoverage); null when it didn't. */
export type Report = { coverage: number | null } & (
  | { by: (typeof REQUEST_DIMS)[number]; kind: "requests"; rows: RequestGroup[] }
  | { by: (typeof TOOL_DIMS)[number]; kind: "tools"; rows: ToolGroup[] }
  | { by: "section"; kind: "sections"; rows: SectionGroup[] }
);

/** The ledger grouped by one dimension within a scope, biggest first. A window reaching before the ledger's coverage
 *  starts at the coverage instead (a single run or ticket reads all of its own), and the report says so. */
export function usageReport(db: Db, by: By, scope: Scope = {}): Report {
  const own = scope.ticket != null;
  const cov = !own && scope.since != null ? coveredSince(db, scope.since) : !own ? coveredSince(db, 0) : null;
  const s: Scope = cov ? { ...scope, since: cov.since } : scope;
  const coverage = cov?.coverage ?? null;
  if (by === "section") return { coverage, by, kind: "sections", rows: sectionGroups(db, s) };
  if ((TOOL_DIMS as readonly string[]).includes(by)) {
    const tool = by as (typeof TOOL_DIMS)[number];
    return { coverage, by: tool, kind: "tools", rows: toolGroups(db, tool, s) };
  }
  const rows = requestGroups(db, by, s);
  // Tool time under the same groups (tool_runs carry the same tags; a model is a request's, so by model it's none).
  const toolMs = new Map<string, number>();
  if (by !== "model") for (const r of toolMsGroups(db, by, s)) toolMs.set(r.key, r.ms);
  return {
    coverage,
    by: by as (typeof REQUEST_DIMS)[number],
    kind: "requests",
    rows: rows.map((r) => ({ ...r, toolMs: toolMs.get(r.key) ?? 0 })),
  };
}

export const fmtTokens = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)}B`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(1)}M`
      : n >= 1e4
        ? `${Math.round(n / 1e3)}k`
        : n >= 1e3
          ? `${(n / 1e3).toFixed(1)}k`
          : String(n);
export const fmtMs = (ms: number) =>
  ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)}h` : ms >= 60_000 ? `${Math.round(ms / 60_000)}m` : `${Math.round(ms / 1000)}s`;

/** A report as a plain-text table. */
export function formatReport(r: Report): string {
  if (!r.rows.length) return `no ledger rows in that scope (the ledger starts with runs from the version that added it)`;
  const pad = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s.padEnd(n));
  const num = (s: string, n = 8) => s.padStart(n);
  const lines: string[] = [];
  if (r.kind === "requests") {
    lines.push(
      `${pad(r.by, 28)}${num("fresh")}${num("cache rd", 10)}${num("input")}${num("written", 9)}${num("output")}${num("requests", 10)}${num("runs", 6)}${num("max ctx", 9)}${num("model", 7)}${num("tools", 7)}`,
    );
    for (const x of r.rows)
      lines.push(
        `${pad(keyText(r.by, x.key), 28)}${num(fmtTokens(x.fresh))}${num(fmtTokens(x.cacheRead), 10)}${num(fmtTokens(x.input))}${num(fmtTokens(x.cacheWrite), 9)}${num(fmtTokens(x.output))}${num(String(x.requests), 10)}${num(String(x.runs), 6)}${num(fmtTokens(x.maxContext), 9)}${num(fmtMs(x.modelMs), 7)}${num(fmtMs(x.toolMs), 7)}`,
      );
    lines.push(
      "",
      "fresh = input + written (to cache) + output; cache rd = read from cache, apart (most of a long run, and cheap); model and tools are time",
    );
    if (r.rows.some((x) => isUnattributed(x.key)))
      lines.push(`Unattributed: tokens on rows with no ${r.by} Radar could pin (stored as NULL; --json shows them as ${UNATTRIBUTED})`);
  } else if (r.kind === "tools") {
    lines.push(`${pad(r.by, 28)}${num("calls")}${num("failed")}${num("time")}${num("args")}${num("results", 9)}`);
    for (const x of r.rows)
      lines.push(
        `${pad(keyText(r.by, x.key), 28)}${num(String(x.calls))}${num(String(x.failed))}${num(fmtMs(x.ms))}${num(fmtTokens(x.argTokens))}${num(fmtTokens(x.resultTokens), 9)}`,
      );
    lines.push("", "args and results are estimated tokens (characters / 4): what each call put into the conversation");
  } else {
    lines.push(`${pad("section", 28)}${num("runs")}${num("avg")}${num("total", 9)}${num("items")}`);
    for (const x of r.rows)
      lines.push(
        `${pad(x.key, 28)}${num(String(x.runs))}${num(fmtTokens(x.avgTokens))}${num(fmtTokens(x.tokens), 9)}${num(x.avgItems == null ? "" : String(x.avgItems))}`,
      );
    lines.push("", "each run's starting context, estimated tokens; items is how many rules the rules section held");
  }
  if (r.coverage != null)
    lines.push(`the ledger covers every run and Radar's own sessions from ${local(r.coverage)}: this starts there, not earlier`);
  return lines.join("\n");
}

/** Every run so far by harness and role, with tokens and cost: what holds and spending caps read (`radar usage`). */
export function usageTotals(db: Db): Record<string, unknown>[] {
  return totals(db);
}
