// Claude Code's OpenTelemetry (code.claude.com/docs/en/monitoring-usage): an `api_request` event for every model call
// it makes, a tool's own included (WebSearch's, which its transcript never shows), and a `tool_result` per tool call.
// Read by `radar telemetry-sink`; the ledger joins it to the transcript by request id (index.ts: claudeLedger).
import type { OtlpEvent, TelemetrySpec } from "../harness.ts";
import { attrBool, attrNum, attrStr } from "../otlp.ts";
import type { TelemetryRecord } from "../telemetry.ts";

/** query_source values that are the agent's own turn (its main thread, or a subagent's, whose requests the
 *  transcript has); any other names what made the call. */
const OWN = /^(sdk|main|repl_main_thread|print|cli|agent:.*|subagent)$/;

const tokens = (bytes: number | null) => (bytes == null ? null : Math.ceil(bytes / 4));

/** One of Claude Code's events as a telemetry record, filed under its session.id; null for one Radar doesn't keep. */
export function claudeRecord(e: OtlpEvent): { session: string | null; record: TelemetryRecord } | null {
  const session = attrStr(e, "session.id");
  const ms = attrNum(e, "duration_ms");
  const at = e.at - (ms ?? 0);
  if (/(^|\.)api_request$/.test(e.name)) {
    const source = attrStr(e, "query_source");
    return {
      session,
      record: {
        kind: "request",
        at,
        ms,
        ttftMs: attrNum(e, "ttft_ms"),
        id: attrStr(e, "request_id"),
        model: attrStr(e, "model"),
        input: attrNum(e, "input_tokens") ?? 0,
        cacheRead: attrNum(e, "cache_read_tokens") ?? 0,
        cacheWrite: attrNum(e, "cache_creation_tokens") ?? 0,
        output: attrNum(e, "output_tokens") ?? 0,
        reasoning: null,
        costUsd: attrNum(e, "cost_usd"),
        via: source && !OWN.test(source) ? source : null,
        parentTool: null,
        tools: null,
      },
    };
  }
  if (/(^|\.)tool_result$/.test(e.name)) {
    const tool = attrStr(e, "tool_name");
    if (!tool) return null;
    return {
      session,
      record: {
        kind: "tool",
        at,
        ms,
        id: attrStr(e, "tool_use_id"),
        tool,
        ok: attrBool(e, "success"),
        parentTool: null,
        argTokens: tokens(attrNum(e, "tool_input_size_bytes")),
        resultTokens: tokens(attrNum(e, "tool_result_size_bytes")),
      },
    };
  }
  return null;
}

export const CLAUDE_TELEMETRY: TelemetrySpec = {
  source: "its transcript, completed by its OpenTelemetry events (the model calls a tool makes itself)",
  grain: "request",
  complete: true,
  gaps: [],
  otlp: {
    // Logs only, as JSON; no prompts, tool details or bodies (each is off unless its own variable turns it on).
    env: {
      CLAUDE_CODE_ENABLE_TELEMETRY: "1",
      OTEL_LOGS_EXPORTER: "otlp",
      OTEL_METRICS_EXPORTER: "none",
      OTEL_TRACES_EXPORTER: "none",
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
      OTEL_LOGS_EXPORT_INTERVAL: "2000",
    },
    record: claudeRecord,
  },
};
