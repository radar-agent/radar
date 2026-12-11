// pi's usage reaches the ledger through Radar's own extension (defaults/harness/pi/radar-usage.ts), which writes a
// telemetry file per session. A session with no such file (one started before the extension, or one it couldn't write)
// falls back to pi's own session file, which has every message's usage and the usage outside them, but no tool timings.
import { readFileSync } from "node:fs";
import type { Ledger, TelemetrySpec } from "../harness.ts";
import { type TelemetryRecord, type TelemetryRequest, telemetryLedger } from "../telemetry.ts";

export const PI_TELEMETRY: TelemetrySpec = {
  source: "Radar's pi extension (each request, tool call, compaction and cache refresh)",
  grain: "request",
  complete: true,
  gaps: ["what each window held"],
};

type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
type Line = {
  type?: string;
  id?: string;
  timestamp?: string;
  kind?: string;
  model?: string;
  usage?: Usage;
  message?: { role?: string; model?: string; usage?: Usage; timestamp?: number; responseId?: string; content?: unknown };
};

/** Epoch ms of an ISO instant, NaN when it isn't one. */
const epochOf = (s: string | undefined): number => {
  try {
    return Temporal.Instant.from(s ?? "").epochMilliseconds;
  } catch {
    return Number.NaN;
  }
};
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const request = (
  u: Usage,
  at: number,
  o: { id?: string | null; model?: string | null; via?: string | null; tools?: number | null },
): TelemetryRequest => ({
  kind: "request",
  at,
  ms: null,
  ttftMs: null,
  id: o.id ?? null,
  model: o.model ?? null,
  input: num(u.input),
  cacheRead: num(u.cacheRead),
  cacheWrite: num(u.cacheWrite),
  output: num(u.output),
  reasoning: null,
  costUsd: typeof u.cost?.total === "number" ? u.cost.total : null,
  via: o.via ?? null,
  parentTool: null,
  tools: o.tools ?? null,
});

/** A session's ledger from pi's own session file (src/harness/pi/index.ts: piSessionFile): each assistant message's
 *  usage, and each usage entry outside them (a compaction's summary, a cache refresh). Null when it can't be read. */
export function piSessionLedger(file: string, session: string): Ledger | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const recs: TelemetryRecord[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let l: Line;
    try {
      l = JSON.parse(raw) as Line;
    } catch {
      continue;
    }
    const at = epochOf(l.timestamp);
    const m = l.message;
    if (l.type === "message" && m?.role === "assistant" && m.usage) {
      const calls = Array.isArray(m.content) ? (m.content as { type?: string }[]).filter((b) => b.type === "toolCall").length : null;
      recs.push(request(m.usage, m.timestamp ?? at, { id: m.responseId ?? null, model: m.model ?? null, tools: calls }));
    } else if ((l.type === "usage" || l.type === "compaction") && l.usage && Number.isFinite(at))
      recs.push(request(l.usage, at, { model: l.model ?? null, via: l.type === "compaction" ? "compaction" : (l.kind ?? "usage") }));
  }
  return recs.length ? telemetryLedger(session, recs) : null;
}
