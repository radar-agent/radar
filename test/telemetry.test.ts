// Harness telemetry (src/harness/telemetry.ts): each harness's report of its model requests and tool calls, kept per
// session and read into the usage ledger. The OTLP bodies below follow the shape Claude Code and Codex sent in a real
// run (attribute names and value types as captured), with synthetic ids and no personal attributes.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import usageExtension, { entryRecords } from "../defaults/harness/pi/radar-usage.ts";
import { ClaudeHarness } from "../src/harness/claude/index.ts";
import { claudeRecord } from "../src/harness/claude/telemetry.ts";
import { CodexHarness, codexParser } from "../src/harness/codex/index.ts";
import { codexRecord } from "../src/harness/codex/telemetry.ts";
import type { Ledger } from "../src/harness/harness.ts";
import { ownCommand, StreamFold } from "../src/harness/kit.ts";
import { otlpEvents } from "../src/harness/otlp.ts";
import { PiHarness, piParser } from "../src/harness/pi/index.ts";
import { piSessionLedger } from "../src/harness/pi/telemetry.ts";
import { ADAPTERS } from "../src/harness/registry.ts";
import {
  appendTelemetry,
  mergeTelemetry,
  pruneTelemetry,
  readTelemetry,
  type TelemetryRecord,
  telemetryFile,
  telemetryLedger,
} from "../src/harness/telemetry.ts";
import { runSink, sinkRecords } from "../src/harness/telemetry-sink.ts";
import { Transcript } from "../src/harness/transcript.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";

let home: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "radar-telemetry-"));
  env = { ...process.env, RADAR_HOME: home };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-10T10:00:00.000Z");
const nano = (ms: number) => `${BigInt(ms) * 1_000_000n}`;
const kv = (key: string, v: string | number | boolean) => ({
  key,
  value:
    typeof v === "string"
      ? { stringValue: v }
      : typeof v === "boolean"
        ? { boolValue: v }
        : Number.isInteger(v)
          ? { intValue: String(v) }
          : { doubleValue: v },
});
const body = (records: { at: number; attrs: Record<string, string | number | boolean> }[], resource: Record<string, string> = {}) => ({
  resourceLogs: [
    {
      resource: { attributes: Object.entries(resource).map(([k, v]) => kv(k, v)) },
      scopeLogs: [
        { logRecords: records.map((r) => ({ timeUnixNano: nano(r.at), attributes: Object.entries(r.attrs).map(([k, v]) => kv(k, v)) })) },
      ],
    },
  ],
});

const SESSION = "11111111-2222-4333-8444-555555555555";
/** A Claude Code run: its main thread's two requests (in the transcript), and WebSearch's own call (in no transcript). */
const claudeBody = () =>
  body([
    {
      at: T0 + 2000,
      attrs: {
        "event.name": "api_request",
        "session.id": SESSION,
        model: "claude-haiku-5-5",
        input_tokens: 2,
        output_tokens: 198,
        cache_read_tokens: 40673,
        cache_creation_tokens: 4285,
        cost_usd: 0.00136293,
        duration_ms: 1115,
        ttft_ms: 364,
        request_id: "req_main_1",
        query_source: "sdk",
      },
    },
    {
      at: T0 + 9000,
      attrs: {
        "event.name": "api_request",
        "session.id": SESSION,
        model: "claude-haiku-5-5",
        input_tokens: 14363,
        output_tokens: 703,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        cost_usd: 0.0117878,
        duration_ms: 3973,
        ttft_ms: 369,
        request_id: "req_search_1",
        query_source: "web_search_tool",
      },
    },
    {
      at: T0 + 9001,
      attrs: {
        "event.name": "tool_result",
        "session.id": SESSION,
        tool_name: "WebSearch",
        tool_use_id: "toolu_search",
        success: "true",
        duration_ms: "3977",
        tool_input_size_bytes: "46",
        tool_result_size_bytes: "3125",
      },
    },
    { at: T0 + 9500, attrs: { "event.name": "user_prompt", "session.id": SESSION, prompt_length: 109 } },
  ]);

test("Claude Code's events become requests and tool calls, a tool's own model call marked by what made it", () => {
  const recs = otlpEvents(claudeBody())
    .map(claudeRecord)
    .filter((r) => r !== null);
  assert.equal(recs.length, 3, "the prompt event isn't kept");
  assert.ok(recs.every((r) => r.session === SESSION));
  const [main, search, tool] = recs.map((r) => r.record);
  assert.deepEqual(
    { at: main?.at, kind: main?.kind, via: main?.kind === "request" ? main.via : "?" },
    { at: T0 + 2000 - 1115, kind: "request", via: null },
    "the main thread's request starts its duration before the event",
  );
  assert.equal(search?.kind === "request" && search.via, "web_search_tool");
  assert.equal(search?.kind === "request" && search.input, 14363);
  assert.deepEqual(tool, {
    kind: "tool",
    at: T0 + 9001 - 3977,
    ms: 3977,
    id: "toolu_search",
    tool: "WebSearch",
    ok: true,
    parentTool: null,
    argTokens: 12,
    resultTokens: 782,
  });
});

/** The transcript's own ledger of the run above: its main-thread request and the WebSearch call that request made. */
const transcriptLedger = (): Ledger => ({
  session: SESSION,
  harness: "claude",
  requests: [
    {
      seq: 1,
      id: "req_main_1",
      parentTool: null,
      at: T0 + 885,
      ms: 1115,
      ttftMs: 364,
      model: "claude-haiku-5-5",
      input: 2,
      cacheRead: 40673,
      cacheWrite: 4285,
      output: 198,
      tools: 1,
      compacted: false,
    },
    {
      seq: 2,
      id: "req_main_2",
      parentTool: null,
      at: T0 + 9100,
      ms: 800,
      ttftMs: 300,
      model: "claude-haiku-5-5",
      input: 2,
      cacheRead: 44958,
      cacheWrite: 1496,
      output: 340,
      tools: 0,
      compacted: false,
    },
  ],
  tools: [
    {
      requestSeq: 1,
      parentTool: null,
      tool: "WebSearch",
      program: null,
      at: T0 + 5024,
      ms: 3977,
      ok: true,
      argTokens: 10,
      resultTokens: 700,
    },
  ],
});

test("the transcript's ledger is completed by telemetry: what it misses is added under the tool that made it, and all renumbered", () => {
  const recs = otlpEvents(claudeBody())
    .map(claudeRecord)
    .flatMap((r) => (r ? [r.record] : []));
  const l = mergeTelemetry(transcriptLedger(), recs);
  assert.equal(l.requests.length, 3, "the matched request isn't added twice");
  const added = l.requests.find((r) => r.id === "req_search_1");
  assert.equal(added?.via, "web_search_tool");
  assert.equal(added?.parentTool, "toolu_search", "made inside the WebSearch call");
  assert.deepEqual(
    l.requests.map((r) => [r.seq, r.id]),
    [
      [1, "req_main_1"],
      [2, "req_search_1"],
      [3, "req_main_2"],
    ],
  );
  assert.equal(l.tools[0]?.requestSeq, 1, "the tool call keeps its request");
  const total = (x: Ledger) => x.requests.reduce((n, r) => n + r.input + r.output + r.cacheRead + r.cacheWrite, 0);
  assert.equal(total(l) - total(transcriptLedger()), 14363 + 703);
});

test("a request the transcript wrote down before it was over takes telemetry's counts, and keeps the transcript's detail", () => {
  const recs = otlpEvents(claudeBody())
    .map(claudeRecord)
    .flatMap((r) => (r ? [r.record] : []));
  const base = transcriptLedger();
  const cut = { ...base, requests: base.requests.map((r) => (r.id === "req_main_1" ? { ...r, output: 2, cacheWrite: 0 } : r)) };
  const l = mergeTelemetry(cut, recs);
  const r = l.requests.find((x) => x.id === "req_main_1");
  assert.deepEqual([r?.input, r?.cacheRead, r?.cacheWrite, r?.output], [2, 40673, 4285, 198]);
  assert.equal(r?.tools, 1);
});

test("a Claude Code session is read from its telemetry alone when its transcript can't be found", () => {
  const recs = otlpEvents(claudeBody())
    .map(claudeRecord)
    .flatMap((r) => (r ? [r.record] : []));
  appendTelemetry(telemetryFile("claude", SESSION, env), recs);
  const l = new ClaudeHarness(DEFAULT_CONFIG).ledger(home, SESSION, { env });
  assert.equal(l?.harness, "claude");
  assert.equal(l?.requests.length, 2);
  assert.equal(l?.tools.length, 1);
  assert.equal(l?.requests[1]?.parentTool, "toolu_search");
});

test("Codex's events: input without its cached tokens, the reasoning kept, a tool call's arguments dropped", () => {
  const recs = otlpEvents(
    body([
      {
        at: T0,
        attrs: {
          "event.name": "codex.sse_event",
          "event.kind": "response.completed",
          "conversation.id": "thread-1",
          model: "openai/gpt-5.1-codex-mini",
          input_token_count: "53049",
          cached_token_count: "2432",
          cache_write_token_count: "0",
          output_token_count: "107",
          reasoning_token_count: "40",
        },
      },
      { at: T0 + 1, attrs: { "event.name": "codex.sse_event", "event.kind": "response.output_text.delta", "conversation.id": "thread-1" } },
      {
        at: T0 + 500,
        attrs: {
          "event.name": "codex.tool_result",
          "conversation.id": "thread-1",
          tool_name: "exec_command",
          call_id: "call_1",
          duration_ms: "21",
          success: "true",
          arguments: '{"cmd":"cat notes.txt"}',
        },
      },
    ]),
  )
    .map(codexRecord)
    .filter((r) => r !== null);
  assert.equal(recs.length, 2, "a delta isn't a request");
  const [req, tool] = recs.map((r) => r.record);
  assert.equal(req?.kind === "request" && req.input, 53049 - 2432);
  assert.equal(req?.kind === "request" && req.cacheRead, 2432);
  assert.equal(req?.kind === "request" && req.reasoning, 40);
  assert.ok(!JSON.stringify(tool).includes("notes.txt"), "no argument text is kept");
  assert.equal(tool?.kind === "tool" && tool.at, T0 + 500 - 21);
});

test("Codex's stream names its thread, and its ledger is that thread's telemetry", () => {
  const parse = codexParser(new Transcript(), null);
  assert.deepEqual(parse('{"type":"thread.started","thread_id":"thread-9"}'), { session: "thread-9" });
  const h = new CodexHarness(DEFAULT_CONFIG);
  assert.equal(h.ledger(home, "thread-9", { env }), null, "nothing recorded");
  appendTelemetry(telemetryFile("codex", "thread-9", env), [
    {
      kind: "request",
      at: T0,
      ms: null,
      ttftMs: null,
      id: null,
      model: "m",
      input: 10,
      cacheRead: 0,
      cacheWrite: 0,
      output: 5,
      reasoning: null,
      costUsd: null,
      via: null,
      parentTool: null,
      tools: null,
    },
  ]);
  assert.equal(h.ledger(home, "thread-9", { env })?.requests.length, 1);
});

test("the sink runs the command with its exporter pointed at it, keeps each event by session, and exits as the command did", async () => {
  const script = join(home, "agent.mjs");
  // A stand-in harness: posts one export to the endpoint it was given (in its environment and in its argv), exits 3.
  writeFileSync(
    script,
    `const [,, url] = process.argv;
     if (url !== process.env.OTEL_EXPORTER_OTLP_ENDPOINT + "/v1/logs") process.exit(9);
     if (process.env.CLAUDE_CODE_ENABLE_TELEMETRY !== "1") process.exit(8);
     await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: process.env.BODY });
     process.exit(3);`,
  );
  const r = await runSink({
    harness: "claude",
    key: null,
    argv: [process.execPath, script, "{{otlp}}/v1/logs"],
    env: { ...env, BODY: JSON.stringify(claudeBody()) },
  });
  assert.deepEqual(r, { code: 3, signal: null });
  const kept = readTelemetry("claude", SESSION, env);
  assert.equal(kept?.length, 3);
  assert.ok(!readFileSync(telemetryFile("claude", SESSION, env), "utf8").includes("prompt_length"));
});

test("the sink files everything under the session Radar named, when it names one", () => {
  const otlp = ADAPTERS.find((a) => a.name === "claude")?.telemetry.otlp;
  assert.ok(otlp);
  const files = sinkRecords("claude", otlp, claudeBody(), { key: "radar-lead-1", env });
  assert.deepEqual([...files.keys()], [telemetryFile("claude", "radar-lead-1", env)]);
});

test("telemetry files nobody wrote to for two weeks are removed", () => {
  const f = telemetryFile("pi", "old", env);
  appendTelemetry(f, [
    { kind: "tool", at: T0, ms: 1, id: "t", tool: "bash", ok: true, parentTool: null, argTokens: null, resultTokens: null },
  ]);
  assert.equal(pruneTelemetry(env, 14 * 86_400_000, Date.now()), 0);
  assert.equal(pruneTelemetry(env, 14 * 86_400_000, Date.now() + 15 * 86_400_000), 1);
  assert.equal(readTelemetry("pi", "old", env), null);
});

test("pi's stream: the session it runs as, and a compaction's model call counted in the run's usage", () => {
  const fold = new StreamFold();
  const parse = piParser(new Transcript());
  const lines = [
    '{"type":"session","version":3,"id":"pi-session-1","timestamp":"2026-12-10T10:00:00.000Z","cwd":"/w"}',
    '{"type":"message_end","message":{"role":"assistant","content":[],"usage":{"input":16,"output":118,"cacheRead":7328,"cacheWrite":0,"cost":{"total":0.0015}},"stopReason":"stop","model":"m"}}',
    '{"type":"compaction_end","reason":"manual","aborted":false,"willRetry":false,"result":{"summary":"…","usage":{"input":360,"output":292,"cacheRead":0,"cacheWrite":0,"cost":{"total":0.00151}}}}',
  ];
  for (const l of lines) fold.add(parse(l));
  assert.equal(fold.session, "pi-session-1");
  assert.equal(fold.usage.input, 16 + 360);
  assert.equal(fold.usage.output, 118 + 292);
});

/** A stand-in for pi's extension API: the handlers registered, fired by name. */
function fakePi() {
  const on = new Map<string, ((e: unknown, ctx: unknown) => unknown)[]>();
  return {
    api: {
      registerFlag: () => {},
      on: (name: string, h: (e: unknown, ctx: unknown) => unknown) => on.set(name, [...(on.get(name) ?? []), h]),
    },
    fire: (name: string, e: unknown, ctx: unknown) => {
      for (const h of on.get(name) ?? []) h(e, ctx);
    },
  };
}

test("Radar's pi extension writes each request, tool call, compaction and cache refresh, once each", () => {
  const dir = join(home, "telemetry", "pi");
  const pi = fakePi();
  usageExtension(pi.api, ["pi", "--radar-telemetry", dir]);
  const entries: Record<string, unknown>[] = [{ type: "usage", id: "u-old", kind: "cache_warm", usage: { cacheRead: 9 } }];
  const ctx = { sessionManager: { getSessionId: () => "pi-1", getEntries: () => entries } };
  pi.fire("session_start", {}, ctx);
  pi.fire("before_provider_request", {}, ctx);
  pi.fire("provider_stream_event", {}, ctx);
  pi.fire(
    "message_end",
    {
      message: {
        role: "assistant",
        model: "m",
        content: [{ type: "toolCall" }],
        usage: { input: 7264, output: 90, cacheRead: 80, cacheWrite: 0, cost: { total: 0.0049 } },
      },
    },
    ctx,
  );
  pi.fire("message_end", { message: { role: "user", content: "hi" } }, ctx);
  pi.fire("tool_execution_start", { toolCallId: "c1", args: { command: "ls -la" } }, ctx);
  pi.fire("tool_execution_end", { toolCallId: "c1", toolName: "bash", isError: false, durationMs: 14, result: { content: "x" } }, ctx);
  entries.push(
    { type: "compaction", id: "k1", timestamp: "2026-12-10T10:05:00.000Z", usage: { input: 360, output: 292, cost: { total: 0.0015 } } },
    { type: "usage", id: "u1", timestamp: "2026-12-10T10:06:00.000Z", kind: "cache_warm", model: "m", usage: { cacheRead: 50000 } },
  );
  pi.fire("session_compact", {}, ctx);
  pi.fire("agent_settled", {}, ctx);
  const recs = readTelemetry("pi", "pi-1", env) as TelemetryRecord[];
  assert.deepEqual(
    recs.map((r) => (r.kind === "request" ? `request:${r.via ?? "own"}` : `tool:${r.tool}`)).sort(),
    ["request:cache_warm", "request:compaction", "request:own", "tool:bash"],
    "the entry there before the session started isn't written again",
  );
  const own = recs.find((r) => r.kind === "request" && !r.via);
  assert.equal(own?.kind === "request" && own.tools, 1);
  const l = new PiHarness(DEFAULT_CONFIG).ledger(home, "pi-1", { env });
  assert.equal(l?.requests.length, 3);
  assert.equal(l?.tools[0]?.ms, 14);
});

test("pi's own session file, for a session with no telemetry: its messages' usage and the usage outside them", () => {
  const file = join(home, "session.jsonl");
  writeFileSync(
    file,
    [
      '{"type":"session","version":3,"id":"pi-2","timestamp":"2026-12-10T10:00:00.000Z","cwd":"/w"}',
      '{"type":"message","id":"a","timestamp":"2026-12-10T10:00:01.000Z","message":{"role":"assistant","model":"m","content":[{"type":"toolCall"}],"usage":{"input":16,"output":118,"cacheRead":7328,"cacheWrite":0}}}',
      '{"type":"compaction","id":"b","timestamp":"2026-12-10T10:00:05.000Z","usage":{"input":360,"output":292}}',
    ].join("\n"),
  );
  const l = piSessionLedger(file, "pi-2");
  assert.equal(l?.requests.length, 2);
  assert.equal(l?.requests[1]?.via, "compaction");
  assert.equal(entryRecords([{ type: "usage", id: "x", usage: { input: 1 } }], new Set(["x"])).length, 0);
});

test("every harness declares where its usage comes from; one whose telemetry Radar receives starts under the sink", () => {
  for (const a of ADAPTERS) {
    assert.ok(a.telemetry.source, `${a.name}: says where its ledger comes from`);
    assert.ok(a.telemetry.grain === "request" || a.telemetry.grain === "turn");
    if (a.telemetry.complete) assert.equal(typeof a.create(DEFAULT_CONFIG).ledger, "function", `${a.name}: complete, so it reads a ledger`);
    if (!a.telemetry.otlp) continue;
    const scratchDir = mkdtempSync(join(home, "scratch-"));
    const argv = a.create(DEFAULT_CONFIG).streamCommand({
      role: "coder",
      system: "s",
      prompt: "p",
      cwd: home,
      tools: ["read"],
      tier: "frontier",
      scratchDir,
    }).argv;
    assert.ok(argv.includes("telemetry-sink") && argv.includes(a.name), `${a.name}: its worker's command runs under the sink`);
    assert.notEqual(ownCommand(argv)[0], argv[0]);
  }
});

test("a ledger built from telemetry alone numbers requests by start and joins each tool call to the request before it", () => {
  const l = telemetryLedger("s", [
    { kind: "tool", at: T0 + 50, ms: 5, id: "t1", tool: "bash", ok: true, parentTool: null, argTokens: 1, resultTokens: 2 },
    {
      kind: "request",
      at: T0 + 100,
      ms: 10,
      ttftMs: null,
      id: null,
      model: "m",
      input: 1,
      cacheRead: 0,
      cacheWrite: 0,
      output: 1,
      reasoning: 3,
      costUsd: null,
      via: null,
      parentTool: null,
      tools: 1,
    },
    {
      kind: "request",
      at: T0,
      ms: 10,
      ttftMs: null,
      id: null,
      model: "m",
      input: 1,
      cacheRead: 0,
      cacheWrite: 0,
      output: 1,
      reasoning: null,
      costUsd: null,
      via: null,
      parentTool: null,
      tools: 1,
    },
  ]);
  assert.deepEqual(
    l.requests.map((r) => [r.seq, r.at]),
    [
      [1, T0],
      [2, T0 + 100],
    ],
  );
  assert.equal(l.tools[0]?.requestSeq, 1);
  assert.equal(l.requests[1]?.gen?.reasoning, 3);
});
