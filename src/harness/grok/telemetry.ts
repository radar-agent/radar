// Grok Build's usage reaches the ledger from its own per-turn report (index.ts: grokLedger, usage.json). Its
// OpenTelemetry adds nothing the ledger needs: its token event is per turn too, it has no cost, it speaks only
// protobuf, and it ignores OTEL_RESOURCE_ATTRIBUTES.
import type { TelemetrySpec } from "../harness.ts";

export const GROK_TELEMETRY: TelemetrySpec = {
  source: "its own per-turn usage report (usage.json)",
  grain: "turn",
  complete: false,
  gaps: ["each request (it reports per turn)", "cost", "tool calls and their durations", "whether a compaction's model calls are counted"],
};
