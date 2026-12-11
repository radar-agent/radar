// Codex's OpenTelemetry (its `[otel]` config, set per run with -c): a `codex.sse_event` for each response the model
// completes, with its tokens, and a `codex.tool_result` per tool call. Its worker and one-shot runs are ephemeral (no
// rollout file), so this is the only per-response record of them. Read by `radar telemetry-sink`.
import type { OtlpEvent, TelemetrySpec } from "../harness.ts";
import { attrBool, attrNum, attrStr } from "../otlp.ts";
import { OTLP_PLACEHOLDER, type TelemetryRecord } from "../telemetry.ts";

/** One of Codex's events as a telemetry record, filed under its conversation (the thread `codex exec` reports);
 *  null for one Radar doesn't keep. A tool call's arguments, which Codex includes, aren't kept. */
export function codexRecord(e: OtlpEvent): { session: string | null; record: TelemetryRecord } | null {
  const session = attrStr(e, "conversation.id");
  if (e.name === "codex.sse_event" && attrStr(e, "event.kind") === "response.completed") {
    // Its input counts cached and written tokens too; Radar's input is the rest.
    const cached = attrNum(e, "cached_token_count") ?? 0;
    const written = attrNum(e, "cache_write_token_count") ?? 0;
    return {
      session,
      record: {
        kind: "request",
        // Sent as the response completes: no start or duration of its own.
        at: e.at,
        ms: null,
        ttftMs: attrNum(e, "ttft_ms"),
        id: null,
        model: attrStr(e, "model"),
        input: Math.max(0, (attrNum(e, "input_token_count") ?? 0) - cached - written),
        cacheRead: cached,
        cacheWrite: written,
        output: attrNum(e, "output_token_count") ?? 0,
        reasoning: attrNum(e, "reasoning_token_count"),
        costUsd: null,
        via: null,
        parentTool: null,
        tools: null,
      },
    };
  }
  if (e.name === "codex.tool_result") {
    const tool = attrStr(e, "tool_name");
    if (!tool) return null;
    const ms = attrNum(e, "duration_ms");
    return {
      session,
      record: {
        kind: "tool",
        at: e.at - (ms ?? 0),
        ms,
        id: attrStr(e, "call_id"),
        tool,
        ok: attrBool(e, "success"),
        parentTool: null,
        argTokens: null,
        resultTokens: null,
      },
    };
  }
  return null;
}

/** The -c overrides that send a run's events to the sink: logs as JSON, and no metrics or traces (Codex's default
 *  metrics go to OpenAI's own collector). */
export const CODEX_OTEL_CONFIG: Record<string, unknown> = {
  "otel.exporter": { "otlp-http": { endpoint: `${OTLP_PLACEHOLDER}/v1/logs`, protocol: "json" } },
  "otel.metrics_exporter": "none",
  "otel.trace_exporter": "none",
};

export const CODEX_TELEMETRY: TelemetrySpec = {
  source: "its OpenTelemetry events",
  grain: "request",
  complete: true,
  gaps: ["cost (priced from the catalog)", "when each request started (only when it completed)", "what each window held"],
  otlp: { env: {}, record: codexRecord },
};
