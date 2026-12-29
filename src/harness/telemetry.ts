// A harness's telemetry: what its runs report about each model request and tool call, in one shape for every harness,
// kept by Radar per session until the usage ledger reads it.
//
// How a record gets here is the adapter's (its `telemetry` declaration, harness.ts): a harness that sends
// OpenTelemetry runs under `radar telemetry-sink` (telemetry-sink.ts), which turns each event into a record with the
// adapter's `otlp.record`; pi's usage extension writes records itself (defaults/harness/pi/radar-usage.ts). Reading
// them back into ledger rows (telemetryLedger, mergeTelemetry) is the same for all. Numbers and ids only: no prompt,
// argument or output text is kept.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { defaultHome } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import type { Ledger, LedgerRequest, LedgerTool } from "./harness.ts";

/** One model request. `input` excludes cache reads and writes (Claude Code's convention): an adapter whose harness
 *  counts cached tokens inside its input subtracts them. */
export type TelemetryRequest = {
  kind: "request";
  /** When it started (epoch ms). */
  at: number;
  ms: number | null;
  ttftMs: number | null;
  /** The provider's request id, when the harness reports one: what joins it to the same request in a transcript. */
  id: string | null;
  model: string | null;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** Of `output`, what the model spent reasoning, when the harness says. */
  reasoning: number | null;
  costUsd: number | null;
  /** What made the call when it wasn't the agent's own turn, in the harness's words: a tool's own model call
   *  (`web_search_tool`), a compaction, a cache refresh. Null for the agent's own. */
  via: string | null;
  /** The tool call that started the thread it's in (a subagent's), when the harness says. */
  parentTool: string | null;
  /** How many tool calls it asked for, when known. */
  tools: number | null;
};

/** One tool call. */
export type TelemetryTool = {
  kind: "tool";
  /** When it started (epoch ms). */
  at: number;
  ms: number | null;
  /** The harness's id for the call. */
  id: string | null;
  tool: string;
  ok: boolean | null;
  parentTool: string | null;
  argTokens: number | null;
  resultTokens: number | null;
};

export type TelemetryRecord = TelemetryRequest | TelemetryTool;

/** Where `radar telemetry-sink` puts its endpoint in a command that takes it as an argument (Codex's
 *  `-c otel.exporter=…`). */
export const OTLP_PLACEHOLDER = "{{otlp}}";

/** Telemetry files older than this are removed: the ledger reads a run's as it ends, and the lead's within days. */
export const TELEMETRY_KEEP_MS = 14 * 86_400_000;

/** Where a harness's telemetry for one session is kept: <home>/telemetry/<harness>/<session>.jsonl. The home is the
 *  one `env` names (RADAR_HOME), so a run, its sink and the ledger reading it agree on a worker machine too. */
export function telemetryFile(harness: string, session: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(telemetryDir(harness, env), `${session.replace(/[^A-Za-z0-9_.-]/g, "")}.jsonl`);
}

/** The folder a harness's telemetry files are in, for a harness that writes them itself (pi's extension). */
export const telemetryDir = (harness: string, env: NodeJS.ProcessEnv = process.env): string =>
  join(defaultHome(env).telemetry, harness.replace(/[^A-Za-z0-9_-]/g, ""));

/** Adds records to a session's file. */
export function appendTelemetry(file: string, records: TelemetryRecord[]): void {
  if (!records.length) return;
  mkdirSync(join(file, ".."), { recursive: true });
  appendFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(""));
}

/** A session's records, oldest first; null when it has no file. A line that isn't a record is skipped. */
export function readTelemetry(harness: string, session: string, env: NodeJS.ProcessEnv = process.env): TelemetryRecord[] | null {
  const file = telemetryFile(harness, session, env);
  if (!existsSync(file)) return null;
  const out: TelemetryRecord[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as TelemetryRecord;
      if ((r.kind === "request" || r.kind === "tool") && Number.isFinite(r.at)) out.push(r);
    } catch {}
  }
  return out.sort((a, b) => a.at - b.at);
}

/** When a session's telemetry was last written (epoch ms), or null with none: the lead's fold reads a file again only
 *  once it changed. */
export function telemetryWritten(harness: string, session: string, env: NodeJS.ProcessEnv = process.env): number | null {
  try {
    return Math.floor(statSync(telemetryFile(harness, session, env)).mtimeMs);
  } catch {
    return null;
  }
}

/** Removes telemetry files not written to for `keepMs`, one file at a time. Never throws. */
export function pruneTelemetry(env: NodeJS.ProcessEnv = process.env, keepMs = TELEMETRY_KEEP_MS, now = nowMs()): number {
  let removed = 0;
  try {
    const root = defaultHome(env).telemetry;
    if (!existsSync(root)) return 0;
    for (const h of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()))
      for (const f of readdirSync(join(root, h.name)).filter((n) => n.endsWith(".jsonl"))) {
        const p = join(root, h.name, f);
        try {
          if (now - statSync(p).mtimeMs > keepMs) {
            rmSync(p, { force: true });
            removed++;
          }
        } catch {}
      }
  } catch {}
  return removed;
}

const asRequest = (r: TelemetryRequest): Omit<LedgerRequest, "seq"> => ({
  id: r.id,
  parentTool: r.parentTool,
  at: r.at,
  ms: r.ms,
  ttftMs: r.ttftMs,
  model: r.model,
  input: r.input,
  cacheRead: r.cacheRead,
  cacheWrite: r.cacheWrite,
  output: r.output,
  tools: r.tools ?? 0,
  compacted: false,
  est: null,
  gen: r.reasoning != null ? { reasoning: r.reasoning, reasoningExact: true, answers: 0, calls: 0 } : null,
  via: r.via,
});

/** The innermost tool call running over [at, at + ms]: the call a tool's own model request was made by. */
function runningTool(tools: TelemetryTool[], at: number, ms: number | null): TelemetryTool | null {
  const end = at + (ms ?? 0);
  let best: TelemetryTool | null = null;
  for (const t of tools) {
    if (t.ms == null || !t.id) continue;
    if (t.at <= at && t.at + t.ms >= end && (!best || (best.ms ?? 0) > t.ms)) best = t;
  }
  return best;
}

/** A tool call's request: the last one in its thread that started before it. */
function requestOf(reqs: LedgerRequest[], t: { at: number; parentTool: string | null }): number | null {
  let seq: number | null = null;
  for (const r of reqs) if (r.parentTool === t.parentTool && r.at <= t.at) seq = r.seq;
  return seq;
}

/** A session's ledger from its telemetry alone: one row per request, numbered by when each started, and each tool
 *  call joined to the request before it in its thread. A tool's own model call with no thread of its own is put under
 *  the tool call that was running when it was made. */
export function telemetryLedger(session: string, records: TelemetryRecord[], harness?: string): Ledger {
  const tools = records.filter((r): r is TelemetryTool => r.kind === "tool");
  const requests = records
    .filter((r): r is TelemetryRequest => r.kind === "request")
    .map((r) => ({ ...asRequest(r), parentTool: r.parentTool ?? (r.via ? (runningTool(tools, r.at, r.ms)?.id ?? null) : null) }))
    .sort((a, b) => a.at - b.at)
    .map((r, i) => ({ ...r, seq: i + 1 }));
  return {
    session,
    ...(harness ? { harness } : {}),
    grain: "request",
    requests,
    tools: tools.map((t) => toolRow(t, requests)),
  };
}

const toolRow = (t: TelemetryTool, reqs: LedgerRequest[]): LedgerTool => ({
  requestSeq: requestOf(reqs, t),
  parentTool: t.parentTool,
  tool: t.tool,
  program: null,
  at: t.at,
  ms: t.ms,
  ok: t.ok,
  argTokens: t.argTokens ?? 0,
  resultTokens: t.resultTokens ?? 0,
});

/** A ledger read from a transcript, completed by telemetry. A request both have (matched by request id) takes
 *  telemetry's token counts: telemetry reports it once it's over, while a transcript can keep the counts it opened
 *  with. The transcript's rows keep the rest of their detail (categories, output split, tool calls). A request only
 *  telemetry has is added, a tool's own model calls under the tool call that made them, and everything is numbered
 *  again by when it started. A request with no id can't be matched, so none is added for it. */
export function mergeTelemetry(base: Ledger, records: TelemetryRecord[]): Ledger {
  const known = new Set(base.requests.map((r) => r.id).filter(Boolean));
  const tools = records.filter((r): r is TelemetryTool => r.kind === "tool");
  const reported = new Map(records.flatMap((r) => (r.kind === "request" && r.id != null ? [[r.id, r] as const] : [])));
  const counted = base.requests.map((r) => {
    const t = r.id ? reported.get(r.id) : undefined;
    return t ? { ...r, input: t.input, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite, output: t.output } : r;
  });
  const extra = [...reported.values()]
    .filter((r) => !known.has(r.id))
    .map((r) => ({ ...asRequest(r), parentTool: r.parentTool ?? runningTool(tools, r.at, r.ms)?.id ?? null, seq: 0 }));
  if (!extra.length) return { ...base, requests: counted };
  const all = [...counted.map((r) => ({ r, old: r.seq as number | null })), ...extra.map((r) => ({ r, old: null }))].sort(
    (a, b) => a.r.at - b.r.at,
  );
  const seqOf = new Map<number, number>();
  const requests = all.map(({ r, old }, i) => {
    if (old != null) seqOf.set(old, i + 1);
    return { ...r, seq: i + 1 };
  });
  return {
    ...base,
    requests,
    tools: base.tools.map((t) => ({ ...t, requestSeq: t.requestSeq == null ? null : (seqOf.get(t.requestSeq) ?? null) })),
  };
}
