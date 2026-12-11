// Radar's usage telemetry for pi: every model request, tool call, compaction and cache refresh of a session, written
// as it happens to <dir>/<session id>.jsonl in the shape the usage ledger reads (src/harness/telemetry.ts:
// TelemetryRecord). Numbers and ids only: no prompt, argument or output text.
//
// Loaded with `pi --extension <this file> --radar-telemetry <dir>` (src/harness/pi/index.ts). pi's own record of a
// session leaves out a headless run's (--no-session), and its stream leaves out the model calls that aren't messages:
// a compaction's summary and a cache refresh. This sees all of them.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
type Entry = { type?: string; id?: string; timestamp?: string; kind?: string; model?: string; usage?: Usage };
// biome-ignore lint/suspicious/noExplicitAny: pi's context type isn't a dependency of Radar.
type Ctx = any;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const tokens = (v: unknown) => {
  try {
    return Math.ceil((typeof v === "string" ? v : JSON.stringify(v ?? "")).length / 4);
  } catch {
    return null;
  }
};

/** A request record from pi's usage, as the ledger reads it. */
export function requestRecord(
  u: Usage,
  o: {
    at: number;
    ms: number | null;
    ttftMs: number | null;
    id?: string | null;
    model?: string | null;
    via?: string | null;
    tools?: number | null;
  },
) {
  return {
    kind: "request",
    at: o.at,
    ms: o.ms,
    ttftMs: o.ttftMs,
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
  };
}

/** The usage entries pi keeps outside its messages (a compaction's summary, a cache refresh, an extension's), as
 *  request records, skipping the ones in `seen` (and adding the rest to it). */
export function entryRecords(entries: Entry[], seen: Set<string>) {
  const out: ReturnType<typeof requestRecord>[] = [];
  for (const e of entries) {
    if ((e.type !== "usage" && e.type !== "compaction") || !e.usage || !e.id || seen.has(e.id)) continue;
    seen.add(e.id);
    const at = Date.parse(e.timestamp ?? "");
    out.push(
      requestRecord(e.usage, {
        at: Number.isFinite(at) ? at : Date.now(),
        ms: null,
        ttftMs: null,
        model: e.model ?? null,
        via: e.type === "compaction" ? "compaction" : (e.kind ?? "usage"),
      }),
    );
  }
  return out;
}

// biome-ignore lint/suspicious/noExplicitAny: pi's ExtensionAPI isn't a dependency of Radar.
export default function (pi: any, argv: string[] = process.argv) {
  pi.registerFlag("radar-telemetry", { type: "string", description: "Where Radar keeps this run's usage (a folder)" });
  const at = argv.indexOf("--radar-telemetry");
  const dir = at >= 0 ? argv[at + 1] : undefined;
  if (!dir) return;
  // Never in the run's way: a record that can't be written is dropped.
  const write = (ctx: Ctx, rec: unknown) => {
    try {
      const id = String(ctx?.sessionManager?.getSessionId?.() ?? "").replace(/[^A-Za-z0-9_.-]/g, "");
      if (!id) return;
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, `${id}.jsonl`), `${JSON.stringify(rec)}\n`);
    } catch {}
  };
  const entries = (ctx: Ctx): Entry[] => {
    try {
      return (ctx?.sessionManager?.getEntries?.() ?? []) as Entry[];
    } catch {
      return [];
    }
  };
  // Entries already there when this process started (a resumed session) were recorded by the one before it.
  const seen = new Set<string>();
  const flush = (ctx: Ctx) => {
    for (const r of entryRecords(entries(ctx), seen)) write(ctx, r);
  };
  let started: number | null = null;
  let firstByte: number | null = null;
  const tools = new Map<string, { at: number; args: number | null }>();

  pi.on("session_start", (_e: unknown, ctx: Ctx) => {
    for (const e of entries(ctx)) if (e.id) seen.add(e.id);
  });
  pi.on("before_provider_request", () => {
    started = Date.now();
    firstByte = null;
  });
  pi.on("provider_stream_event", () => {
    if (firstByte === null) firstByte = Date.now();
  });
  pi.on(
    "message_end",
    (
      e: { message?: { role?: string; usage?: Usage; model?: string; responseId?: string; timestamp?: number; content?: unknown } },
      ctx: Ctx,
    ) => {
      const m = e.message;
      if (m?.role !== "assistant" || !m.usage) return;
      const now = Date.now();
      const begun = started ?? m.timestamp ?? now;
      const calls = Array.isArray(m.content) ? (m.content as { type?: string }[]).filter((b) => b.type === "toolCall").length : null;
      write(
        ctx,
        requestRecord(m.usage, {
          at: begun,
          ms: now - begun,
          ttftMs: started !== null && firstByte !== null ? firstByte - started : null,
          id: m.responseId ?? null,
          model: m.model ?? null,
          tools: calls,
        }),
      );
      started = null;
      firstByte = null;
    },
  );
  pi.on("tool_execution_start", (e: { toolCallId?: string; args?: unknown }) => {
    if (e.toolCallId) tools.set(e.toolCallId, { at: Date.now(), args: tokens(e.args) });
  });
  pi.on(
    "tool_execution_end",
    (e: { toolCallId?: string; toolName?: string; isError?: boolean; durationMs?: number; result?: unknown }, ctx: Ctx) => {
      const now = Date.now();
      const t = e.toolCallId ? tools.get(e.toolCallId) : undefined;
      if (e.toolCallId) tools.delete(e.toolCallId);
      const ms = typeof e.durationMs === "number" ? e.durationMs : t ? now - t.at : null;
      write(ctx, {
        kind: "tool",
        at: t?.at ?? now - (ms ?? 0),
        ms,
        id: e.toolCallId ?? null,
        tool: e.toolName ?? "?",
        ok: typeof e.isError === "boolean" ? !e.isError : null,
        parentTool: null,
        argTokens: t?.args ?? null,
        resultTokens: tokens((e.result as { content?: unknown } | undefined)?.content ?? e.result),
      });
    },
  );
  pi.on("session_compact", (_e: unknown, ctx: Ctx) => flush(ctx));
  pi.on("agent_settled", (_e: unknown, ctx: Ctx) => flush(ctx));
  pi.on("session_shutdown", (_e: unknown, ctx: Ctx) => flush(ctx));
}
