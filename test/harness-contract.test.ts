// The harness contract (AGENTS.md, "Changing models, harnesses or how agents start"), checked for every adapter in
// ADAPTERS: a harness added there is checked here without anyone writing its test, and fails until it has a fixture
// below (its own words: a stream that failed, one that recovered, how it says it's down). What's checked:
//   - every way it starts (a headless run, a worker's stream, an attended tab) carries the model and the effort, and
//     each connection it declares starts it differently;
//   - every tool call goes through Radar's pre-tool hook (hookCommand, which fails closed, with a matcher that lets no
//     tool past; or an extension that asks it and blocks), and the role's tools reach it as an explicit allowlist;
//   - mid-run messages and the lead's news have a way in (hook.steerOn, hook.stop);
//   - a harness that reports each call's result (hook.toolEnds) wires its post-tool hook;
//   - a failed model call is a failure, and a run that recovered isn't (StreamFold, the last turn decides);
//   - its words for being down are known (isAgentDown), in its stream and in its session log;
//   - what it says it supports is backed by what it declares.
// Nothing here starts a real harness: PATH holds only stand-ins that record what they were started with.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { isLoggedOut, isUsageLimit, resetTime } from "../src/harness/down.ts";
import type { HarnessAdapter, InteractiveSpec, RunSpec, Tool } from "../src/harness/harness.ts";
import { effortArg, ownCommand, StreamFold } from "../src/harness/kit.ts";
import { ADAPTERS, harnessModel, harnessNotes } from "../src/harness/registry.ts";
import { parseRoute, type Route } from "../src/harness/routes.ts";
import { downIn } from "../src/lead/fallback.ts";
import { hookCommand, RADAR_CMD } from "../src/lib/self.ts";
import { setSecret } from "../src/secrets/vault.ts";
import { type World, world } from "./helpers.ts";

// Stand-ins for every harness's binary, and nothing else that could be one: a test never reaches a real CLI.
const BIN = mkdtempSync(join(tmpdir(), "radar-contract-bin-"));
process.env.PATH = `${BIN}:/usr/bin:/bin`;
// A harness started under `radar telemetry-sink` files its telemetry in this home, never the person's.
const HOME_DIR = mkdtempSync(join(tmpdir(), "radar-contract-home-"));
process.env.RADAR_HOME = HOME_DIR;
process.on("exit", () => {
  rmSync(BIN, { recursive: true, force: true });
  rmSync(HOME_DIR, { recursive: true, force: true });
});

type Fixture = {
  /** A configuration it runs on (its model is swapped to check the model reaches it). */
  route: string;
  /** How its pre-tool hook is wired: hookCommand in its argv or the files they point to, or an extension file it loads
   *  (pi) that asks `radar hook pre-tool` and blocks when that fails. */
  hook: "command" | { extension: string };
  /** The flag that lists a role's tools, and what it's started with for a role that has none; null for a harness whose
   *  tools follow from other settings (Codex: the sandbox and web search). */
  allowlist: { flag: string; none: string } | null;
  /** Its event stream: a run whose last turn failed, and one that ended in a completed turn (after a reported retry,
   *  where the harness reports one). A harness that reports cost reports it in `recovered`. */
  failed: string[];
  recovered: string[];
  /** Its words for being down, as it writes them: one sample for each kind its `down` declares. */
  down: { limit?: string[]; login?: string[]; resets?: string[] };
  /** Lines of its session log, one of them a failed call that says the agent is down (for an adapter with one). */
  sessionDown?: Record<string, unknown>[];
};

const FIXTURES: Record<string, Fixture> = {
  claude: {
    route: "claude/subscription/sonnet",
    hook: "command",
    allowlist: { flag: "--tools", none: "--tools" },
    failed: [
      '{"type":"system","subtype":"init","session_id":"s-1"}',
      '{"type":"result","subtype":"success","is_error":true,"result":"Claude AI usage limit reached|1764800000","total_cost_usd":0,"usage":{"input_tokens":0,"output_tokens":0}}',
    ],
    recovered: [
      '{"type":"system","subtype":"init","session_id":"s-1"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"API Error: 529 overloaded, retrying"}]}}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"Done."}]}}',
      '{"type":"result","subtype":"success","is_error":false,"result":"Done.","total_cost_usd":0.0123,"usage":{"input_tokens":10,"output_tokens":2},"modelUsage":{"claude-sonnet-4-6":{}}}',
    ],
    down: {
      limit: ["You've hit your 5-hour limit · resets 3pm (America/Los_Angeles)"],
      login: ["Invalid API key · Please run /login", "OAuth token has expired"],
      resets: ["You've hit your limit · resets 8:40pm (America/Denver)"],
    },
    sessionDown: [
      { type: "user", message: { role: "user", content: "Carry on." } },
      {
        type: "assistant",
        isApiErrorMessage: true,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "You've hit your 5-hour limit · resets 3pm (America/Los_Angeles)" }],
        },
      },
    ],
  },
  pi: {
    route: "pi/openrouter/z-ai/glm-5.3-flash",
    hook: { extension: "radar-guard.ts" },
    allowlist: { flag: "--tools", none: "--no-tools" },
    failed: [
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "429 Rate limit exceeded",
          usage: { input: 5, output: 0 },
        },
      }),
    ],
    recovered: [
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "503 upstream overloaded",
          usage: { input: 5, output: 0 },
        },
      }),
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Done." }],
          stopReason: "stop",
          usage: { input: 10, output: 2, cost: { total: 0.0004 } },
        },
      }),
      JSON.stringify({ type: "agent_end" }),
    ],
    down: {},
    sessionDown: [
      { type: "message", message: { role: "user", content: [{ type: "text", text: "Carry on." }] } },
      { type: "message", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "429 Rate limit exceeded" } },
    ],
  },
  codex: {
    route: "codex/subscription/gpt-5.5",
    hook: "command",
    allowlist: null,
    failed: [
      '{"type":"thread.started","thread_id":"t-1"}',
      '{"type":"turn.started"}',
      '{"type":"error","message":"You\'ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at 9:41 PM."}',
      '{"type":"turn.failed","error":{"message":"You\'ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at 9:41 PM."}}',
    ],
    recovered: [
      '{"type":"thread.started","thread_id":"t-1"}',
      '{"type":"turn.started"}',
      '{"type":"error","message":"Reconnecting... 1/5 (stream disconnected before completion)"}',
      '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"Done."}}',
      '{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":2}}',
    ],
    down: {
      limit: ["You've hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits"],
      login: ["Your access token could not be refreshed. Please log out and sign in again."],
      resets: ["You've hit your usage limit. Try again at 9:41 PM.", "You've hit your usage limit. Try again at Dec 4th, 2026 9:41 PM."],
    },
    sessionDown: [
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Carry on." }],
          internal_chat_message_metadata_passthrough: { content_item_kinds: ["user.text"] },
        },
      },
      { type: "event_msg", payload: { type: "task_complete", error: { message: "You've hit your usage limit. Try again at 9:41 PM." } } },
    ],
  },
  grok: {
    route: "grok/cursor/grok-4.6",
    hook: "command",
    allowlist: { flag: "--tools", none: "--tools" },
    failed: ['{"type":"end","stopReason":"rate_limit","error":"Rate limit reached for your plan"}'],
    recovered: [
      '{"type":"text","data":"Done."}',
      '{"type":"usage","usage":{"input_tokens":10,"output_tokens":2,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"reasoning_tokens":0}}',
      '{"type":"end","stopReason":"end_turn","sessionId":"38f01147","usage":{"input_tokens":10,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":2,"reasoning_tokens":0,"total_tokens":12},"modelUsage":{"grok-4.6":{}}}',
    ],
    down: {
      login: ["Not signed in. To authenticate without a browser, run:\n  grok login --device-code"],
      limit: [
        "Increase limits for faster responses: You're out of usage. Switch to Auto or Composer 2.5, or ask your admin to increase your limit to continue.",
      ],
    },
  },
};

let w: World;
const scratch: string[] = [];
beforeEach(() => (w = world()));
afterEach(() => {
  w.cleanup();
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
});

const fixture = (a: HarnessAdapter): Fixture => {
  const f = FIXTURES[a.name];
  assert.ok(
    f,
    `${a.name} has no fixture in test/harness-contract.test.ts: add its stream, its words for being down and its session log there`,
  );
  return f;
};

const runSpec = (r: Route, o: { tools?: Tool[]; effort?: RunSpec["effort"] } = {}): RunSpec => ({
  role: "coder",
  system: "Do the ticket.",
  prompt: "Go.",
  cwd: w.clone,
  tools: o.tools ?? ["read", "bash"],
  tier: "frontier",
  connection: r.connection,
  model: harnessModel(r),
  effort: o.effort === undefined ? "high" : o.effort,
  ticket: "rd-aaaaaa",
  env: { PATH: process.env.PATH ?? "" },
});
const inTab = (r: Route, o: Parameters<typeof runSpec>[1] = {}): InteractiveSpec => {
  const dir = mkdtempSync(join(tmpdir(), "radar-contract-scratch-"));
  scratch.push(dir);
  return { ...runSpec(r, o), scratchDir: dir, label: "rd-aaaaaa" };
};

/** What a stand-in for `bin` was last started with. */
function fake(bin: string): () => string[] {
  const out = join(BIN, `${bin}.argv`);
  writeFileSync(join(BIN, bin), `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a"; done > '${out}'\n`, { mode: 0o755 });
  return () => (existsSync(out) ? readFileSync(out, "utf8").split("\0").slice(0, -1) : []);
}

/** Every way the harness starts, for a spec: [path, argv, the scratch dir its files went to]. */
function starts(a: HarnessAdapter, r: Route, o: Parameters<typeof runSpec>[1] = {}): [string, string[], string | null][] {
  const h = a.create(w.cfg);
  const stream = h.streamCommand(inTab(r, o));
  // A harness whose telemetry Radar receives starts under `radar telemetry-sink`: the stand-in is its own command.
  const own = ownCommand(stream.argv);
  const argvOf = fake(own[0] as string);
  h.runHeadless(runSpec(r, o));
  const headless = argvOf();
  assert.ok(headless.length, `${a.name}: the headless run started ${own[0]}`);
  const tab = inTab(r, o);
  return [
    ["headless", headless, null],
    ["stream", own, null],
    ["interactive", ownCommand(h.interactiveCommand(tab)), tab.scratchDir],
  ];
}

/** The argv, and every file it or the scratch dir points to: where a harness's hooks and settings may be written. */
function haystack(argv: string[], dir: string | null): string {
  const parts = [...argv];
  const seen = new Set<string>();
  const walk = (p: string, depth: number) => {
    if (seen.has(p) || depth > 4 || !existsSync(p)) return;
    seen.add(p);
    const s = statSync(p);
    if (s.isDirectory()) for (const n of readdirSync(p)) walk(join(p, n), depth + 1);
    else if (s.size < 1_000_000) parts.push(readFileSync(p, "utf8"));
  };
  for (const x of argv) if (isAbsolute(x)) walk(x, 0);
  if (dir) walk(dir, 0);
  return parts.join("\n");
}
const mentions = (argv: string[], v: string) => argv.some((x) => x === v || x.includes(`"${v}"`));

test("every adapter in ADAPTERS has a fixture here", () => {
  for (const a of ADAPTERS) fixture(a);
  assert.deepEqual(
    Object.keys(FIXTURES).filter((n) => !ADAPTERS.some((a) => a.name === n)),
    [],
    "a fixture for a harness Radar no longer has",
  );
});

for (const a of ADAPTERS) {
  test(`${a.name}: every start carries the model and the effort it's given`, () => {
    const f = fixture(a);
    const r = parseRoute(f.route);
    const one = { ...r, model: "model-one" };
    const two = { ...r, model: "model-two" };
    const arg = (x: Route) => harnessModel(x) as string;
    for (const [path, argv] of starts(a, one)) {
      assert.ok(argv.includes(arg(one)), `${path}: the model (${arg(one)}) in ${argv.join(" ")}`);
      if (a.supports.effort) assert.ok(mentions(argv, effortArg(a.efforts, "high") as string), `${path}: the effort`);
    }
    for (const [path, argv] of starts(a, two))
      assert.ok(argv.includes(arg(two)) && !argv.includes(arg(one)), `${path}: another model, another argv`);
    if (a.supports.effort) {
      const low = starts(a, one, { effort: "low" });
      const high = starts(a, one, { effort: "high" });
      low.forEach(([path, argv], i) => {
        assert.notDeepEqual(argv, high[i]?.[1], `${path}: the effort changes how it starts`);
      });
      const none = starts(a, one, { effort: null });
      none.forEach(([path, argv], i) => {
        assert.notDeepEqual(argv, high[i]?.[1], `${path}: no effort asked is the harness's own default`);
      });
    }
  });

  test(`${a.name}: each connection it declares starts it differently, its key from the vault or withheld`, () => {
    const conns = a.connections ?? [];
    const r = parseRoute(fixture(a).route);
    const c = { db: w.db, home: w.home };
    if (!conns.length) {
      assert.deepEqual(a.connectionEnv(c, r), {}, "no declared connections: no environment of its own");
      return;
    }
    for (const k of conns) if (k.secret) setSecret(w, "human:me", k.secret, `sk-${k.id}-from-the-vault`);
    const seen = new Set<string>();
    for (const k of conns) {
      const route = { ...r, connection: k.id };
      const env = a.connectionEnv(c, route);
      for (const v of k.withhold ?? []) assert.equal(env[v], "", `${k.id}: ${v} your shell exports is withheld`);
      if (k.auth === "api-key") {
        assert.ok(k.secret && k.keyVars?.length, `${k.id}: an API-key connection names its secret and where the key goes`);
        for (const v of k.keyVars ?? []) assert.equal(env[v], `sk-${k.id}-from-the-vault`, `${k.id}: ${v} is the vault's key`);
        assert.equal(a.hubSecret(k.id), k.secret, `${k.id}: the hub can supply it`);
      } else {
        for (const v of k.keyVars ?? []) assert.equal(env[v] ?? "", "", `${k.id}: no key on a subscription`);
      }
      const argv = a.create(w.cfg).streamCommand(inTab(route)).argv;
      const key = JSON.stringify({ env, argv });
      assert.ok(!seen.has(key), `${k.id} starts it as another connection does`);
      seen.add(key);
    }
  });

  test(`${a.name}: every tool call goes through Radar's pre-tool hook, and the role's tools are an explicit list`, () => {
    const f = fixture(a);
    const r = parseRoute(f.route);
    const cmd = hookCommand("pre-tool", a.name);
    for (const [path, argv, dir] of starts(a, r)) {
      const hay = haystack(argv, dir);
      if (f.hook === "command") {
        assert.ok(hay.includes(cmd) || hay.includes(JSON.stringify(cmd).slice(1, -1)), `${path}: hookCommand("pre-tool", "${a.name}")`);
        for (const m of hay.matchAll(/"?matcher"?\s*[:=]\s*"([^"]*)"/g))
          assert.ok(["*", ".*", ""].includes(m[1] as string), `${path}: a matcher that lets no tool past (${m[1]})`);
      } else {
        const { extension } = f.hook;
        const ext = argv.find((x) => isAbsolute(x) && x.endsWith(extension));
        assert.ok(ext, `${path}: its extension (${extension})`);
        const src = readFileSync(ext, "utf8");
        assert.match(
          src,
          new RegExp(`hook \\$\\{event\\} --harness ${a.name}|hook pre-tool --harness ${a.name}`),
          `${path}: the extension asks radar's hook`,
        );
        assert.match(src, /block: true/, `${path}: and blocks when it can't`);
      }
    }
    if (f.hook === "command") {
      // Fails closed: if radar can't run at all, the call is refused (exit 2), not let through with a warning.
      const broken = spawnSync("sh", ["-c", cmd.replace(RADAR_CMD, "'/nonexistent/node' '/nonexistent/radar.js'")], {
        encoding: "utf8",
        input: "{}",
      });
      assert.equal(broken.status, 2, `${a.name}'s pre-tool hook fails closed`);
    }
    // The tools: an explicit list, never the harness's defaults; a role with none gets none.
    const toolsOf = (tools: Tool[]) => a.create(w.cfg).streamCommand(inTab(r, { tools })).argv;
    const none = toolsOf([]);
    const read = toolsOf(["read"]);
    const all = toolsOf(["read", "write", "edit", "bash", "web"]);
    assert.notDeepEqual(read, all, "the role's tools change how it starts");
    if (f.allowlist) {
      assert.notDeepEqual(none, read, "no tools isn't the harness's defaults");
      assert.ok(none.includes(f.allowlist.none), `no tools: ${f.allowlist.none}`);
      assert.ok(read.includes(f.allowlist.flag), `a role's tools: ${f.allowlist.flag}`);
    }
  });

  test(`${a.name}: a harness that says it reports each call's result wires its post-tool hook`, () => {
    // hook.toolEnds lets the silence watchdog wait on a call in flight (src/conductor/silence.ts): claimed without
    // post-tool wired, every call would read as in flight for ever, and a hung worker would get workerToolMinutes.
    if (!a.hook.toolEnds) return;
    const f = fixture(a);
    const cmd = hookCommand("post-tool", a.name);
    for (const [path, argv, dir] of starts(a, parseRoute(f.route))) {
      const hay = haystack(argv, dir);
      if (f.hook === "command")
        assert.ok(hay.includes(cmd) || hay.includes(JSON.stringify(cmd).slice(1, -1)), `${path}: hookCommand("post-tool", "${a.name}")`);
      else {
        const ext = argv.find((x) => isAbsolute(x) && x.endsWith((f.hook as { extension: string }).extension)) as string;
        assert.match(readFileSync(ext, "utf8"), /tool_result[\s\S]*"post-tool"/, `${path}: the extension tells radar post-tool`);
      }
    }
  });

  test(`${a.name}: mid-run messages and the lead's news have a way in`, () => {
    assert.match(a.hook.deny("Never push to main"), /Never push to main/, "a denied call says why");
    assert.match(a.hook.stop("“Ship it” finished"), /“Ship it” finished/, "the lead's news as its turn ends");
    if (a.supports.steer) {
      assert.ok(a.hook.steerOn, "steer: a hook a message rides on");
      const reply = a.hook.steerOn === "pre-tool" ? a.hook.allow("Stop and rebase") : a.hook.postTool("Stop and rebase");
      assert.match(reply, /Stop and rebase/, `steer: the ${a.hook.steerOn} reply carries the message`);
    }
  });

  test(`${a.name}: a failed model call is a failure, and a run that recovered isn't (the last turn decides)`, () => {
    const f = fixture(a);
    const r = parseRoute(f.route);
    const fold = (lines: string[]) => {
      const s = new StreamFold();
      const parse = a.create(w.cfg).streamCommand(inTab(r)).parse;
      for (const l of lines) s.add(parse(l));
      return s;
    };
    const failed = fold(f.failed);
    assert.ok(failed.error, "the failed run reports why");
    assert.ok(isUsageLimit(failed.error) || isLoggedOut(failed.error), `and it reads as the agent being down: ${failed.error}`);
    const ok = fold(f.recovered);
    assert.equal(ok.error, null, "the recovered run isn't a failure");
    assert.ok(ok.text, "and has its answer");
    if (a.supports.cost) assert.ok(ok.usage.costUsd > 0, "cost: it reports what the run cost");
  });

  test(`${a.name}: its words for being down are known`, () => {
    const f = fixture(a);
    for (const kind of ["limit", "login"] as const) {
      const own = a.down?.[kind];
      if (own)
        assert.ok(
          f.down[kind]?.some((s) => own.test(s)),
          `a sample of its ${kind} words, to check its \`down.${kind}\` against`,
        );
      for (const s of f.down[kind] ?? []) assert.ok((kind === "limit" ? isUsageLimit : isLoggedOut)(s), `${kind}: ${s}`);
    }
    if (a.down?.resets?.length) assert.ok(f.down.resets?.length, "a sample of how it says a limit resets");
    for (const s of f.down.resets ?? []) assert.ok(resetTime(s) !== null, `a reset in ${s}`);
  });

  test(`${a.name}: what it says it supports is backed by what it declares`, () => {
    const f = fixture(a);
    if (a.supports.resume) assert.ok(a.sessionLog, "resume: a session log to resume from");
    if (a.supports.effort) assert.ok(a.efforts.length, "effort: the levels it takes");
    if (!a.supports.mcp)
      assert.ok(
        harnessNotes(a).some((n) => /MCP/.test(n)),
        "no MCP: its switch says so",
      );
    if (a.sessionLog) {
      assert.ok(f.sessionDown?.length, "a session log: lines of it to read");
      assert.ok(downIn(f.sessionDown ?? [], a.name), "the lead's fallback reads a down message in it");
      assert.equal(downIn((f.sessionDown ?? []).slice(0, 1), a.name), null, "and nothing in an ordinary turn");
    }
  });
}
