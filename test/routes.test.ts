// Routes: which model runs each role, with fallback; what a machine offers; pi's own errors reaching Radar.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { applyCatalog, budgetHold, budgetsOf, effortFor, layerOff, windowEnd, windowStart } from "../src/harness/catalog.ts";
import { type RouteState, roleRouteLine } from "../src/harness/models-view.ts";
import { OfferError, parsePiModels, readModelsJson, removeServer, saveServer, setProviderKey, tokens } from "../src/harness/offers.ts";
import { parsePiEvents } from "../src/harness/pi/index.ts";
import { accountOf, harnessModel, parseRoute, pickRoute, routesFor, routeText, validateRoutes } from "../src/harness/routes.ts";
import { DEFAULT_CONFIG, patchConfig } from "../src/lib/config.ts";
import { nowMs } from "../src/lib/time.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

test("a configuration is harness/connection/model@effort; the older forms still read; its connection is what a limit holds", () => {
  assert.deepEqual(parseRoute("claude/subscription/opus@high"), {
    harness: "claude",
    connection: "subscription",
    model: "opus",
    effort: "high",
  });
  assert.deepEqual(parseRoute("pi/openrouter/deepseek/deepseek-v4-pro"), {
    harness: "pi",
    connection: "openrouter",
    model: "deepseek/deepseek-v4-pro",
    effort: null,
  });
  assert.deepEqual(parseRoute("pi/ollama/qwen3-coder:30b@off"), {
    harness: "pi",
    connection: "ollama",
    model: "qwen3-coder:30b",
    effort: "off",
  });
  assert.deepEqual(parseRoute("claude:opus"), { harness: "claude", connection: "subscription", model: "opus", effort: null }, "older form");
  assert.deepEqual(parseRoute("pi:openrouter/a/b"), { harness: "pi", connection: "openrouter", model: "a/b", effort: null }, "older form");
  assert.deepEqual(parseRoute("pi"), { harness: "pi", connection: null, model: null, effort: null });
  assert.throws(() => parseRoute("gpt-4"), /isn't a configuration/);
  assert.throws(() => parseRoute("claude/subscription/opus@turbo"), /effort is one of/);
  assert.equal(routeText(parseRoute("claude:opus")), "claude/subscription/opus");
  assert.equal(harnessModel(parseRoute("pi/openrouter/a/b")), "openrouter/a/b", "pi takes provider/model");
  assert.equal(harnessModel(parseRoute("claude/subscription/opus@max")), "opus");
  assert.equal(accountOf(parseRoute("claude/api/sonnet")), "claude/api");
  assert.equal(accountOf(parseRoute("pi/ollama/qwen3-coder:30b")), "pi/ollama");
  assert.throws(() => validateRoutes({ coder: [] }), /non-empty list/);
  assert.throws(() => patchConfig(w.home, { routes: { coder: ["nope"] } }), /isn't a configuration/);
});

test("a role's configurations: the ticket's own, then the role's, then *, then the old harness setting; the first that can run", () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    harness: "claude" as const,
    routes: { coder: ["claude/subscription/opus", "pi/openrouter/a/b"], "*": ["claude/subscription/sonnet"] },
  };
  const any = () => true;
  assert.deepEqual(
    routesFor(cfg, "coder", "frontier", any).routes.map((r) => r.model),
    ["opus", "a/b"],
  );
  assert.equal(routesFor(cfg, "researcher", "frontier", any).from, "routes.*");
  assert.deepEqual(routesFor(cfg, "coder", "frontier", any, "pi/ollama/x").routes, [
    { harness: "pi", connection: "ollama", model: "x", effort: null },
  ]);
  const legacy = routesFor({ ...DEFAULT_CONFIG, harness: "auto" }, "coder", "small", (h) => h === "claude");
  assert.deepEqual(
    [legacy.from, legacy.routes[0]],
    ["harness auto", { harness: "claude", connection: "subscription", model: "haiku", effort: null }],
    "no routes: as before",
  );
  const p = pickRoute(cfg.routes.coder.map(parseRoute), {
    available: any,
    held: (a) => (a === "claude/subscription" ? "a usage limit" : null),
  });
  assert.deepEqual(
    [p.route?.model, p.skipped],
    ["a/b", [{ route: "claude/subscription/opus", why: "a usage limit" }]],
    "Claude held: the next one",
  );
  const off = pickRoute(cfg.routes.coder.map(parseRoute), {
    available: any,
    held: () => null,
    blocked: (r) => (r.harness === "claude" ? "switched off" : null),
  });
  assert.equal(off.route?.model, "a/b", "a switched-off layer is skipped like a held one");
});

test("the switches: hosted catalogs are picked, Claude Code and your servers are on; any layer can be switched off; effort follows", () => {
  const base = { ...DEFAULT_CONFIG };
  const opus = parseRoute("claude/subscription/opus");
  const ds = parseRoute("pi/openrouter/deepseek/deepseek-v4-pro");
  const mine = parseRoute("pi/ollama/qwen3-coder:30b");
  assert.equal(layerOff(base, opus), null);
  assert.match(String(layerOff(base, ds)), /only uses the models you pick/);
  assert.equal(layerOff(base, mine, { custom: true }), null, "a server you run: on");
  let cat = applyCatalog({}, [{ op: "switch", target: "pi/openrouter/deepseek/deepseek-v4-pro", on: true }]);
  assert.equal(layerOff({ ...base, catalog: cat }, ds), null, "picked");
  cat = applyCatalog(cat, [{ op: "switch", target: "pi/openrouter", on: false }]);
  assert.match(String(layerOff({ ...base, catalog: cat }, ds)), /pi\/openrouter is switched off/);
  cat = applyCatalog(cat, [
    { op: "switch", target: "pi/openrouter", on: null },
    { op: "switch", target: "claude", on: false },
  ]);
  assert.match(String(layerOff({ ...base, catalog: cat }, opus)), /Claude Code is switched off/);
  assert.equal(layerOff({ ...base, catalog: cat }, ds), null, "back to its default: still picked");
  // Effort: max off for opus. A ticket at xhigh keeps xhigh; one pinned @max can't run; a model with no levels gets none.
  const noMax = { ...base, catalog: applyCatalog({}, [{ op: "switch", target: "claude/subscription/opus", on: false, effort: "max" }]) };
  assert.match(String(layerOff(noMax, parseRoute("claude/subscription/opus@max"))), /max effort is switched off/);
  assert.equal(effortFor(noMax, opus, "xhigh", null), "xhigh");
  const onlyLow = {
    ...base,
    catalog: applyCatalog(
      {},
      ["medium", "high", "xhigh", "max"].map((e) => ({
        op: "switch" as const,
        target: "claude/subscription/opus",
        on: false,
        effort: e as never,
      })),
    ),
  };
  assert.equal(effortFor(onlyLow, opus, "xhigh", null), "low", "moved to the nearest level left on");
  assert.equal(effortFor(base, ds, "high", ["off", "low", "medium", "high"]), "high");
  assert.equal(effortFor(base, ds, "xhigh", ["off", "low", "medium", "high"]), "high", "a model without xhigh gets its highest below");
  assert.equal(effortFor(base, mine, "high", []), null, "no levels to choose");
  assert.throws(() => applyCatalog({}, [{ op: "switch", target: "pi/x", on: false, effort: "max" }]), /switched on a model/);
  assert.throws(
    () => applyCatalog({}, [{ op: "budgets", connection: "pi/openrouter", budgets: [{ window: "day", usd: 0, action: "warn" }] }]),
    /above 0/,
  );
  assert.deepEqual(applyCatalog({}, [{ op: "add", connection: "claude/subscription", model: "claude-fable-6" }]).models, {
    "claude/subscription/claude-fable-6": { added: true, enabled: true },
  });
});

test("a spending cap counts the connection's runs in its window: it warns, or holds when set to", () => {
  const now = nowMs();
  const ins = w.db.prepare(
    "INSERT INTO usage (at, harness, role, ticket, model, input, output, cache_read, cache_write, cost_usd, context_tokens, ms, config, connection) VALUES (?, 'pi', 'coder', NULL, 'm', 0, 0, 0, 0, ?, 0, 0, 'pi/openrouter/m', 'pi/openrouter')",
  );
  ins.run(now - 1000, 12);
  ins.run(now - 1000, 9);
  ins.run(windowStart("month", now) - 1000, 500); // last month's: not counted
  const warn = {
    ...DEFAULT_CONFIG,
    catalog: { connections: { "pi/openrouter": { budgets: [{ window: "day" as const, usd: 20, action: "warn" as const }] } } },
  };
  assert.deepEqual(
    budgetsOf(w.db, warn, "pi/openrouter", now).map((b) => [b.spent, b.over]),
    [[21, true]],
  );
  assert.equal(budgetHold(w.db, warn, "pi/openrouter", now), null, "a warning cap doesn't hold");
  const hold = {
    ...DEFAULT_CONFIG,
    catalog: { connections: { "pi/openrouter": { budgets: [{ window: "day" as const, usd: 20, action: "hold" as const }] } } },
  };
  const h = budgetHold(w.db, hold, "pi/openrouter", now);
  assert.match(String(h?.why), /spent \$21\.00 of its \$20 day cap/);
  assert.equal(h?.until, windowEnd("day", now));
  assert.equal(budgetHold(w.db, hold, "claude/subscription", now), null, "only that connection");
});

test("pi's failed model call reaches Radar, though pi exits 0; a later success clears it", () => {
  const fail = JSON.stringify({
    type: "message_end",
    message: { role: "assistant", content: [], stopReason: "error", errorMessage: "429: Rate limit exceeded", usage: {} },
  });
  const ok = JSON.stringify({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop", usage: { output: 3 } },
  });
  assert.equal(parsePiEvents(fail).error, "429: Rate limit exceeded");
  assert.equal(parsePiEvents([fail, ok].join("\n")).error, null);
});

test("what pi offers: its model list parses, and servers you run go in its models.json, keeping the rest", () => {
  const listed = parsePiModels(
    "provider    model                 context  max-out  thinking  images\nopenrouter  z-ai/glm-5.3-flash    1M       128K     yes       no\nollama      qwen3-coder:30b       32.8K    8.2K     no        no\n",
  );
  assert.deepEqual(
    listed.map((m) => [m.provider, m.model, m.context, m.maxOut, m.thinking]),
    [
      ["openrouter", "z-ai/glm-5.3-flash", 1_000_000, 128_000, true],
      ["ollama", "qwen3-coder:30b", 32_800, 8_200, false],
    ],
  );
  assert.equal(tokens("131.1K"), 131_100);
  const dir = mkdtempSync(join(tmpdir(), "radar-pi-"));
  try {
    writeFileSync(
      join(dir, "models.json"),
      JSON.stringify({ $schema: "x", providers: { mine: { baseUrl: "http://a/v1", api: "openai-completions", models: [] } } }),
    );
    saveServer(
      { id: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1/", models: [{ id: "qwen3-coder:30b", context: 65536 }] },
      dir,
    );
    const m = readModelsJson(dir);
    assert.ok(m.providers?.mine, "someone else's entry stays");
    assert.equal(m.providers?.ollama?.baseUrl, "http://127.0.0.1:11434/v1");
    assert.deepEqual(
      m.providers?.ollama?.models?.[0]?.cost,
      { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      "a server you run costs nothing",
    );
    assert.equal(JSON.parse(readFileSync(join(dir, "models.json"), "utf8")).$schema, "x");
    assert.equal(statSync(join(dir, "models.json")).mode & 0o777, 0o600);
    assert.throws(
      () => saveServer({ id: "openrouter", name: "x", baseUrl: "http://a", models: [{ id: "m", context: 32768 }] }, dir),
      /hosted providers/,
    );
    assert.throws(
      () => saveServer({ id: "box", name: "x", baseUrl: "http://a", models: [{ id: "m", context: 2048 }] }, dir),
      /context window/,
    );
    removeServer("ollama", dir);
    assert.equal(readModelsJson(dir).providers?.ollama, undefined);
    assert.throws(() => setProviderKey("acme", "k", dir), OfferError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("keys and servers are the person's to set up; routes the lead's or the person's", () => {
  const bash = (command: string) => ({ tool: "bash" as const, name: "Bash", input: { command }, cwd: "/tmp" });
  const lead = loadRole(w.home, "lead");
  const coder = loadRole(w.home, "coder");
  assert.equal(decide(bash("radar models key openrouter"), lead, w.home).allow, false);
  assert.equal(decide(bash("radar models server add box --url http://x"), lead, w.home).allow, false);
  assert.equal(decide(bash("radar models route coder pi/openrouter/a/b"), lead, w.home).allow, true);
  for (const cmd of [
    "radar models enable pi/openrouter/a/b",
    "radar models disable claude",
    "radar models budget pi/openrouter --day 5",
    "radar models pick pi/openrouter all",
  ])
    assert.equal(decide(bash(cmd), lead, w.home).allow, false, cmd);
  assert.equal(decide(bash("radar models route coder pi:openrouter/a/b"), coder, w.home).allow, false);
});

test("a long-running process follows a setting changed elsewhere (the UI, radar models route), without a restart", async () => {
  const { followConfig, loadConfig } = await import("../src/lib/config.ts");
  const cfg = loadConfig(w.home);
  const holder = { cfg }; // the conductor, the PR follower and the rest share the one object
  let seen = followConfig(w.home, cfg, 0);
  await new Promise((r) => setTimeout(r, 15));
  patchConfig(w.home, { routes: { coder: ["claude:opus"] } });
  seen = followConfig(w.home, cfg, seen);
  assert.deepEqual(holder.cfg.routes, { coder: ["claude:opus"] });
  const { writeFileSync: write } = await import("node:fs");
  await new Promise((r) => setTimeout(r, 15));
  write(`${w.home.root}/config.json`, "{ not json");
  let warned = "";
  followConfig(w.home, cfg, seen, (e) => (warned = e.message));
  assert.ok(warned, "a broken file is reported");
  assert.deepEqual(holder.cfg.routes, { coder: ["claude:opus"] }, "and the settings in use stay");
});

test("a ticket's own configuration is its worker's: its reviewer runs on the reviewer's routes", async () => {
  const { chmodSync, mkdirSync } = await import("node:fs");
  const { runRole } = await import("../src/harness/index.ts");
  const { createTicket } = await import("../src/tasks/tickets.ts");
  const { consoleLogger } = await import("../src/lib/log.ts");
  // The hub has Claude Code and no pi: the ticket's worker ran on a local model on a worker machine.
  const bin = join(w.dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "claude"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  try {
    const cfg = { ...w.cfg, routes: { "code-reviewer": ["claude/subscription/sonnet@high"] } };
    const t = createTicket(w.db, "human:me", { title: "Fix the skill's paths", model: "pi/llamacpp/local" });
    const r = runRole(
      { db: w.db, home: w.home, cfg, log: consoleLogger("t", "off") },
      { role: "code-reviewer", task: "Review this change.", input: "", ticket: t, timeoutMs: 10_000 },
    );
    assert.equal(r.ranOn, "claude/subscription/sonnet@high", "the reviewer's own route, not the ticket's");
  } finally {
    process.env.PATH = path;
  }
});

test("radar models route <role> reads a role's list: why each configuration can't start now, and the one it starts on", () => {
  const at = (route: string, state: RouteState["state"], why: string | null) => ({ route, state, why }) as RouteState;
  const coder = {
    name: "coder",
    description: "",
    tier: "frontier" as const,
    own: true,
    from: "its own",
    routes: [
      at("claude/subscription/opus@medium", "held", "a usage limit, until 13:14"),
      at("codex/subscription/gpt-6.2-sol@high", "held", "a usage limit, until 13:39"),
      at("pi/openrouter/deepseek/deepseek-v4.1-flash@high", "ok", null),
    ],
  };
  assert.equal(
    roleRouteLine(coder),
    "coder (its own list): claude/subscription/opus@medium (held: a usage limit, until 13:14) → codex/subscription/gpt-6.2-sol@high (held: a usage limit, until 13:39) → pi/openrouter/deepseek/deepseek-v4.1-flash@high; starts on pi/openrouter/deepseek/deepseek-v4.1-flash@high",
  );
  assert.match(
    roleRouteLine({ ...coder, from: "default", routes: coder.routes.slice(0, 1) }),
    /^coder \(the \* list\): .*; starts on nothing now \(it waits\)$/,
  );
});
