// Grok Build as a harness (src/harness/grok/), and the kit it's made from (src/harness/kit.ts). The payloads and stream
// lines are Grok Build 2.0.9's own, captured from real runs (paths shortened).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { isAgentDown, isLoggedOut, isUsageLimit } from "../src/conductor/conductor.ts";
import { tell } from "../src/conductor/tell.ts";
import { GrokHarness, grokAdapter, grokParser, hookPlugin, parseGrokModels } from "../src/harness/grok/index.ts";
import { harnessTools, headlessFromStream } from "../src/harness/kit.ts";
import { Transcript } from "../src/harness/transcript.ts";
import { handleHook } from "../src/hook/hook.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { hookCommand, RADAR_CMD } from "../src/lib/self.ts";
import { normalizeAll } from "../src/policy/policy.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());
const ctx = (env: NodeJS.ProcessEnv) => ({ home: w.home, db: w.db, log: consoleLogger("t", "off"), env });

/** A PreToolUse payload as Grok Build sends it: camelCase tool fields, Claude Code's event and session names beside them. */
const pre = (toolName: string, toolInput: Record<string, unknown>) =>
  JSON.stringify({
    hookEventName: "pre_tool_use",
    hook_event_name: "PreToolUse",
    sessionId: "s-1",
    session_id: "s-1",
    cwd: "/work",
    toolName,
    toolInput,
    toolInputTruncated: false,
  });

test("Grok Build's tool calls read as Radar's: its names and input keys, through the kit's aliases", () => {
  const [bash] = normalizeAll("grok", JSON.parse(pre("run_terminal_command", { command: "npm test", description: "Run tests" })));
  assert.equal(bash?.tool, "bash");
  assert.equal(bash?.input.command, "npm test");
  const [read] = normalizeAll("grok", JSON.parse(pre("read_file", { target_file: "/work/a.ts" })));
  assert.deepEqual([read?.tool, read?.input.file_path], ["read", "/work/a.ts"]);
  const [edit] = normalizeAll("grok", JSON.parse(pre("search_replace", { file_path: "/work/a.ts", old_string: "a", new_string: "b" })));
  assert.equal(edit?.tool, "edit");
  const [ls] = normalizeAll("grok", JSON.parse(pre("list_dir", { target_directory: "/work", pattern: "*" })));
  assert.deepEqual([ls?.tool, ls?.input.path], ["read", "/work"]);
  assert.equal(normalizeAll("grok", JSON.parse(pre("image_gen", {})))[0]?.tool, "other", "a tool Radar doesn't know is judged as other");
});

test("a refused call is denied in the format Grok Build obeys; an allowed one says nothing", () => {
  const coder = ctx({ RADAR_ROLE: "coder" });
  const denied = JSON.parse(handleHook(coder, "pre-tool", "grok", pre("run_terminal_command", { command: "git push origin main" })));
  assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
  assert.ok(denied.hookSpecificOutput.permissionDecisionReason);
  assert.equal(handleHook(coder, "pre-tool", "grok", pre("read_file", { target_file: join(w.clone, "README.md") })), "");
});

test("a harness that can't add to a prompt gets what Radar would have added with its next tool call, or as its turn ends", () => {
  const lead = ctx({ RADAR_ROLE: "lead" });
  const prompt = (text: string) => JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s-1", prompt: text });
  assert.equal(
    handleHook(lead, "prompt", "grok", prompt("From now on, always use pnpm in this repo.")),
    "",
    "Grok Build discards it, so nothing is sent",
  );
  const post = JSON.parse(
    handleHook(lead, "post-tool", "grok", JSON.stringify({ session_id: "s-1", toolName: "read_file", toolInput: {} })),
  );
  assert.match(post.hookSpecificOutput.additionalContext, /\[ruling check\].*always use pnpm/);
  assert.equal(handleHook(lead, "post-tool", "grok", JSON.stringify({ session_id: "s-1" })), "", "delivered once");
  // No tool call this turn: it arrives as the turn ends.
  handleHook(lead, "prompt", "grok", prompt("Never push to main directly."));
  const stop = JSON.parse(
    handleHook(lead, "stop", "grok", JSON.stringify({ session_id: "s-1", reason: "end_turn", stopHookActive: false })),
  );
  assert.equal(stop.decision, "block");
  assert.match(stop.reason, /Never push to main/);
});

test("Grok Build's second Stop, as the session shuts down, is let through: there's no turn to carry on", async () => {
  const { event } = await import("../src/data/db.ts");
  const { leadCursor } = await import("../src/lead/wake.ts");
  const { createTicket } = await import("../src/tasks/tickets.ts");
  leadCursor(w.db);
  const t = createTicket(w.db, "human:t", { title: "Ship it" });
  event(w.db, `agent:worker-${t.id}`, "released", t.id, { epoch: 1, to: "done", attempts: 0, parked: false, retry_at: null });
  const lead = ctx({ RADAR_ROLE: "lead" });
  assert.equal(handleHook(lead, "stop", "grok", JSON.stringify({ session_id: "s-2", reason: "shutdown" })), "");
  assert.match(
    JSON.parse(handleHook(lead, "stop", "grok", JSON.stringify({ session_id: "s-2", reason: "end_turn" }))).reason,
    /“Ship it” finished/,
    "the news waited for a real turn end",
  );
});

const STREAM = [
  '{"type":"available_commands","tools":["run_terminal_command","read_file"],"commands":[]}',
  '{"type":"thought","data":"The"}',
  '{"type":"text","data":"I\'ll"}',
  '{"type":"text","data":" run it."}',
  '{"type":"usage","usage":{"input_tokens":0,"output_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"reasoning_tokens":0}}',
  '{"type":"tool_call","toolCallId":"c-1","title":"run_terminal_command","kind":"execute","status":"pending","toolName":"run_terminal_command","rawInput":{"command":"echo allowed-word","description":"Echo allowed-word"},"content":[],"locations":[]}',
  '{"type":"tool_call_update","toolCallId":"c-1","status":"completed","content":[{"type":"content","content":{"type":"text","text":"allowed-word"}}],"rawOutput":null,"locations":[]}',
  '{"type":"text","data":"Done: it printed allowed-word."}',
  '{"type":"usage","usage":{"input_tokens":17897,"output_tokens":156,"cache_read_input_tokens":21504,"cache_creation_input_tokens":0,"reasoning_tokens":78}}',
  '{"type":"end","stopReason":"end_turn","sessionId":"38f01147","requestId":"r","cwd":"/work","usage":{"input_tokens":17897,"cache_read_input_tokens":21504,"cache_creation_input_tokens":0,"output_tokens":156,"reasoning_tokens":78,"total_tokens":39557},"num_turns":2,"modelUsage":{"grok-4.6":{"inputTokens":17897}}}',
];

test("Grok Build's stream: the last thing it said, the step and its result, usage with cache reads apart, the session", () => {
  const parse = grokParser(new Transcript({ cwd: "/work", width: () => 100 }));
  const out = STREAM.map(parse).filter(Boolean);
  const printed = out.map((e) => e?.print ?? "").join("\n");
  assert.match(printed, /I'll run it\./);
  assert.match(printed, /Echo allowed-word/);
  const end = out.at(-1);
  assert.equal(end?.final, "Done: it printed allowed-word.");
  assert.deepEqual(end?.usage, { input: 17897, output: 156, cacheRead: 21504, cacheWrite: 0, costUsd: 0 });
  assert.equal(end?.session, "38f01147");
  assert.equal(end?.model, "grok-4.6");
  assert.equal(end?.error, undefined);
  const failed = parse('{"type":"end","stopReason":"rate_limit","error":"Rate limit reached for your plan"}');
  assert.match(
    failed?.error ?? "",
    /rate_limit.*Rate limit reached/,
    "a stop that isn't the turn's end is a failure, in words isAgentDown knows",
  );
});

test("a headless run is the stream, read by the same parser (the kit)", () => {
  const lines = STREAM.join("\n").replace(/'/g, "'\\''");
  const r = headlessFromStream(
    { argv: ["sh", "-c", `printf '%s\\n' '${lines}'`], parse: grokParser(new Transcript()) },
    { cwd: w.clone, env: process.env, model: null },
  );
  assert.equal(r.ok, true);
  assert.equal(r.text, "Done: it printed allowed-word.");
  assert.equal(r.usage.cacheRead, 21504);
  assert.equal(r.session, "38f01147");
  const bad = headlessFromStream(
    { argv: ["sh", "-c", "echo 'not signed in' >&2; exit 3"], parse: grokParser(new Transcript()) },
    { cwd: w.clone, env: process.env, model: null },
  );
  assert.equal(bad.ok, false);
  assert.match(bad.error ?? "", /not signed in/);
});

test("Grok Build starts with Radar's hooks from a plugin of its own, Radar's prompt, and only the role's tools", () => {
  const h = new GrokHarness(w.cfg);
  const spec = {
    role: "reviewer",
    system: "Review it.",
    prompt: "go",
    cwd: w.clone,
    tools: ["read", "grep", "find"] as ("read" | "grep" | "find")[],
    tier: "frontier" as const,
    model: "grok-4.7",
    effort: "max" as const,
    scratchDir: w.home.root,
  };
  const argv = h.streamCommand(spec).argv;
  const at = (flag: string) => argv[argv.indexOf(flag) + 1];
  assert.equal(at("--rules"), "Review it.", "Radar's prompt is added to Grok Build's own, which carries its tool instructions");
  assert.equal(at("--model"), "grok-4.7");
  assert.equal(at("--effort"), "high", "its highest level stands in for xhigh and max");
  assert.deepEqual(at("--tools")?.split(",").sort(), ["glob", "grep", "list_dir", "read_file"]);
  assert.ok(argv.includes("--disable-web-search") && argv.includes("--no-subagents") && argv.includes("--no-memory"));
  assert.match(at("--disallowed-tools") ?? "", /spawn_subagent.*use_tool/, "tools Radar can't see into are never given");
  const hooks = JSON.parse(readFileSync(join(at("--plugin-dir") as string, "hooks", "hooks.json"), "utf8")).hooks;
  assert.equal(hooks.PreToolUse[0].hooks[0].command, hookCommand("pre-tool", "grok"));
  assert.equal(hooks.PreToolUse[0].hooks[0].failClosed, true, "if Radar can't answer, the call doesn't run");
  assert.ok(hooks.Stop && hooks.PostToolUse && hooks.UserPromptSubmit);
  // A coder's shell goes by its id: the name the model sees "names no tool" to --tools, which then holds nothing back.
  const coder = h.streamCommand({ ...spec, role: "coder", tools: ["read", "write", "edit", "bash", "grep", "find"] }).argv;
  const allowed = coder[coder.indexOf("--tools") + 1]?.split(",") ?? [];
  assert.ok(allowed.includes("run_terminal_cmd") && !allowed.includes("run_terminal_command"), allowed.join(","));
  // A role with no tools: Grok Build has no empty allowlist (an empty or unknown one leaves every tool), so it gets
  // only its to-do list, and the tools Radar knows are refused as well.
  const none = h.streamCommand({ ...spec, tools: [] }).argv;
  assert.equal(none[none.indexOf("--tools") + 1], "todo_write");
  const refused = none[none.indexOf("--disallowed-tools") + 1]?.split(",") ?? [];
  for (const t of ["run_terminal_cmd", "read_file", "write", "search_replace", "Delete", "spawn_subagent", "use_tool"])
    assert.ok(refused.includes(t), t);
  assert.equal(refused.includes("todo_write"), false);
  assert.deepEqual(harnessTools({ run_terminal_command: "Bash", write: "Write", Delete: "Write", search_replace: "Edit" }, ["write"]), [
    "write",
    "Delete",
  ]);
});

test("every way Grok Build starts passes an explicit tool list: a tool Radar doesn't know is never given", () => {
  const h = new GrokHarness(w.cfg);
  const spec = {
    role: "reviewer",
    system: "s",
    prompt: "go",
    cwd: w.clone,
    tools: [] as "read"[],
    tier: "frontier" as const,
    scratchDir: w.home.root,
  };
  for (const tools of [[], ["read"], ["read", "bash", "web"]] as ("read" | "bash" | "web")[][]) {
    for (const argv of [h.streamCommand({ ...spec, tools }).argv, h.interactiveCommand({ ...spec, tools })]) {
      const i = argv.indexOf("--tools");
      assert.ok(i > 0 && argv[i + 1], `--tools for [${tools.join(",")}]`);
    }
  }
});

test("Grok Build's guardrail fails closed: if Radar can't even start, the hook exits 2, which Grok Build reads as a deny", () => {
  const dir = hookPlugin(join(w.dir, "grok-plugin"));
  const hooks = JSON.parse(readFileSync(join(dir, "hooks", "hooks.json"), "utf8")).hooks;
  const pre = hooks.PreToolUse[0].hooks[0];
  assert.ok(pre.command.startsWith(RADAR_CMD));
  assert.match(pre.command, /hook pre-tool --harness grok \|\|/);
  // Node gone after an upgrade: exit 2 (deny), not 127 (a failed hook, which without failClosed lets the call run).
  const broken = spawnSync("sh", ["-c", pre.command.replace(RADAR_CMD, "'/nonexistent/node' '/nonexistent/radar.js'")], {
    input: "{}",
    encoding: "utf8",
  });
  assert.equal(broken.status, 2);
  assert.match(broken.stderr, /guardrail couldn't run/);
  assert.equal(pre.failClosed, true, "and a timeout or a crash denies too");
  for (const ev of ["PostToolUse", "UserPromptSubmit", "Stop"])
    assert.doesNotMatch(hooks[ev][0].hooks[0].command, /exit 2/, `${ev} stays advisory`);
});

test("Grok Build signed out is the agent being down: a hold, not a ticket's attempt", () => {
  // Grok Build 2.0.9's own words, run with no sign-in (stream and stderr).
  const stream =
    '{"type":"error","message":"Not signed in. To authenticate without a browser, run:\\n  grok login --device-code\\n\\nAlternatively, set the XAI_API_KEY environment variable or run `grok login` on a machine with a browser."}';
  const why = grokParser(new Transcript())(stream)?.error;
  assert.match(why ?? "", /^Not signed in\./);
  assert.equal(isAgentDown(why), true);
  assert.equal(isLoggedOut("Error: Not signed in. To authenticate without a browser, run:\n  grok login --device-code"), true);
});

test("Grok Build on a Cursor plan out of usage is a usage limit: a hold on its connection, not a ticket's attempt", () => {
  const why =
    "Increase limits for faster responses: You're out of usage. Switch to Auto or Composer 2.5, or ask your admin to increase your limit to continue.";
  assert.equal(isUsageLimit(why), true);
  assert.equal(isAgentDown(why), true);
});

test("a message for a Grok Build worker (radar tell) arrives after its next tool call, once", () => {
  const t = createTicket(w.db, "human:me", { title: "sidebar" });
  const { epoch } = claim(w.db, "conductor", t.id, "w", 600_000);
  tell(w.db, "human:me via lead", t.id, "Put the shared parts in packages/ui, not the app.");
  const worker = ctx({ RADAR_ROLE: "coder", RADAR_TICKET: t.id, RADAR_EPOCH: String(epoch) });
  assert.equal(
    handleHook(worker, "pre-tool", "grok", pre("read_file", { target_file: join(w.clone, "README.md") })),
    "",
    "not with the call itself",
  );
  const post = JSON.parse(
    handleHook(worker, "post-tool", "grok", JSON.stringify({ session_id: "s-1", toolName: "read_file", toolInput: {} })),
  );
  assert.equal(post.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(
    post.hookSpecificOutput.additionalContext,
    /A message for you while you work:\n- From the lead: Put the shared parts in packages\/ui/,
  );
  assert.equal(handleHook(worker, "post-tool", "grok", JSON.stringify({ session_id: "s-1" })), "", "delivered once");
});

test("what Grok Build says about the sign-in and its models", () => {
  const out =
    "You are logged in with cursor.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n  - auto-smart\n  * grok-4.7 (default)\n  - claude-opus-5-5\n";
  assert.deepEqual(parseGrokModels(out), { login: "cursor.com", models: ["auto-smart", "grok-4.7", "claude-opus-5-5"] });
  assert.deepEqual(parseGrokModels("Not logged in. Run grok login."), { login: null, models: [] });
  assert.equal(
    grokAdapter.dataUse({ harness: "grok", connection: "cursor", model: "grok-4.7", effort: null }, { custom: false }).trains,
    "setting",
  );
  assert.ok(hookPlugin);
});

test("Grok Build's usage report is its ledger: one row per turn, cache reads apart from input, its window the turns' average", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { grokLedger, grokUsageFile } = await import("../src/harness/grok/index.ts");
  const home = join(w.dir, "grok-home");
  const env = { GROK_HOME: home };
  const id = "0f0f0f0f-1111-4222-8333-444444444444";
  assert.equal(grokLedger(id, env), null, "no report, no ledger");
  const file = grokUsageFile(id, env);
  assert.equal(file, join(home, "agent-host", "sessions", id, "usage.json"));
  mkdirSync(join(file, ".."), { recursive: true });
  // Its shape (Grok Build 2.0.9): a turn's inputTokens count its cache reads; reasoning is part of the output.
  const turn = (n: number, endedAt: string, input: number, cached: number, output: number, calls: number) => ({
    turnNumber: n,
    endedAt,
    turnId: `t${n}`,
    inputTokens: input,
    outputTokens: output,
    cachedReadTokens: cached,
    cacheCreationTokens: 0,
    reasoningTokens: 10,
    totalTokens: input + output,
    modelCalls: calls,
    turnCount: 1,
    primaryModelId: "grok-4.7",
  });
  writeFileSync(
    file,
    JSON.stringify({
      sessionId: id,
      updatedAt: "2026-12-02T17:00:00.000000+00:00",
      session: { inputTokens: 0 },
      turns: [
        turn(1, "2026-12-02T16:59:00.000000+00:00", 12_000, 8000, 300, 4),
        turn(2, "2026-12-02T17:00:00.000000+00:00", 30_000, 28_000, 500, 2),
      ],
    }),
  );
  const l = grokLedger(id, env);
  assert.ok(l);
  assert.deepEqual([l.harness, l.grain, l.tools.length], ["grok", "turn", 0]);
  assert.deepEqual(
    l.requests.map((r) => [r.seq, r.input, r.cacheRead, r.output, r.context, r.model]),
    [
      [1, 4000, 8000, 300, 3000, "grok-4.7"],
      [2, 2000, 28_000, 500, 15_000, "grok-4.7"],
    ],
  );
  assert.equal(l.requests[0]?.at, Temporal.Instant.from("2026-12-02T16:59:00Z").epochMilliseconds);
  assert.deepEqual(new GrokHarness(w.cfg).ledger("/anywhere", id, { env }), l, "the adapter's ledger is the report, whatever the checkout");
});

test("a Grok Build lead starts under Radar's session id, so its usage report can be found by it", () => {
  const h = new GrokHarness(w.cfg);
  const spec = { role: "lead", system: "s", prompt: "", cwd: w.dir, tools: [], tier: "frontier" as const, scratchDir: w.dir };
  const fresh = h.interactiveCommand({ ...spec, session: { id: "0f0f0f0f-1111-4222-8333-555555555555", resume: false } });
  assert.equal(fresh[fresh.indexOf("--session-id") + 1], "0f0f0f0f-1111-4222-8333-555555555555");
  assert.ok(!h.interactiveCommand({ ...spec, session: { id: "x", resume: true } }).includes("--session-id"), "it can't resume: no id");
});

test("a hook call with no role keeps the lead's policy, and is recorded as unattributed, not as the lead", () => {
  const out = handleHook(ctx({}), "pre-tool", "grok", pre("run_terminal_command", { command: "git push --force origin main" }));
  assert.match(out, /deny|block/i);
  const e = w.db.prepare("SELECT actor FROM events WHERE kind = 'tool_denied'").get() as { actor: string } | undefined;
  assert.equal(e?.actor, "agent:unattributed");
});
