// One-shot runs (runRole: a reviewer, a verifier, the sleep pass) and the Models page's test start agents like any
// worker does: a connection whose agent is down is held for everyone, and nothing starts on a configuration that's
// switched off.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { agentsFailing } from "../src/conductor/conductor.ts";
import { event } from "../src/data/db.ts";
import { runRole } from "../src/harness/index.ts";
import { testRoute } from "../src/harness/models-view.ts";
import { parseRoute } from "../src/harness/routes.ts";
import { checkInvariants, INVARIANTS } from "../src/invariants/invariants.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { nowMs } from "../src/lib/time.ts";
import { createTicket, getTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
let path: string | undefined;
beforeEach(() => {
  w = world();
  path = process.env.PATH;
});
afterEach(() => {
  process.env.PATH = path;
  w.cleanup();
});

/** A stand-in Claude Code on PATH that answers every run with `reply` (its `-p --output-format json` result). */
function fakeClaude(reply: object, code = 1) {
  const bin = join(w.dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a"; done > '${join(bin, "claude.argv")}'\ncat >/dev/null\nprintf '%s\\n' '${JSON.stringify(reply)}'\nexit ${code}\n`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  process.env.PATH = `${bin}:/usr/bin:/bin`;
}
const ctx = (routes: Record<string, string[]>) => ({ db: w.db, home: w.home, cfg: { ...w.cfg, routes }, log: consoleLogger("t", "off") });

test("a reviewer that hits a usage limit holds its connection, as a worker would, and charges its ticket nothing", () => {
  const resets = Math.floor(nowMs() / 1000) + 2 * 3600;
  fakeClaude({ is_error: true, result: `Claude AI usage limit reached|${resets}` });
  const t = createTicket(w.db, "human:me", { title: "Fix the sidebar" });
  const before = getTicket(w.db, t.id);
  const r = runRole(ctx({ "code-reviewer": ["claude/subscription/sonnet"] }), {
    role: "code-reviewer",
    task: "Review this change.",
    input: "",
    ticket: t,
    timeoutMs: 10_000,
  });
  assert.equal(r.ok, false);
  const held = agentsFailing(w.db, nowMs(), "claude/subscription");
  assert.equal(held?.kind, "limit", "the connection is held");
  assert.equal(held?.resets, resets * 1000, "until the limit says it resets");
  assert.equal(agentsFailing(w.db, nowMs(), "pi/openrouter"), null, "only that connection");
  // Not a run of the ticket: nothing claimed, no attempt spent, and the stop names no ticket.
  const exit = w.db.prepare("SELECT actor, ticket, payload FROM events WHERE kind = 'agent_exit'").get() as {
    actor: string;
    ticket: string | null;
    payload: string;
  };
  assert.deepEqual([exit.actor, exit.ticket], ["agent:code-reviewer", null]);
  assert.equal(JSON.parse(exit.payload).for, t.id);
  assert.equal(getTicket(w.db, t.id)?.attempts, before?.attempts);
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'claimed'").get() as { n: number }).n, 0);
  assert.deepEqual(checkInvariants(w.db), [], "no invariant breaks");
});

test("a one-shot that fails for its own reasons holds nothing", () => {
  fakeClaude({ is_error: true, result: "expected JSON, got prose" });
  const r = runRole(ctx({ "code-reviewer": ["claude/subscription/sonnet"] }), {
    role: "code-reviewer",
    task: "Review this change.",
    input: "",
    timeoutMs: 10_000,
  });
  assert.equal(r.ok, false);
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'agent_exit'").get() as { n: number }).n, 0);
  assert.equal(agentsFailing(w.db, nowMs(), "claude/subscription"), null);
});

test("the Models page's test refuses a configuration that's switched off, and says why", () => {
  fakeClaude({ is_error: false, result: "should not run", usage: {} }, 0);
  const off = { ...w.cfg, catalog: { connections: { "claude/subscription": { enabled: false } } } };
  const r = testRoute({ db: w.db, home: w.home, cfg: off }, "claude/subscription/sonnet");
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not tested: claude\/subscription is switched off/);
  const harnessOff = testRoute(
    { db: w.db, home: w.home, cfg: { ...w.cfg, catalog: { harnesses: { claude: { enabled: false } } } } },
    "claude/subscription/sonnet",
  );
  assert.match(harnessOff.error ?? "", /Claude Code is switched off/);
  // Switched on, it runs (the stand-in answers without reading the file, so the tool check fails, but it ran).
  assert.match(testRoute({ db: w.db, home: w.home, cfg: w.cfg }, "claude/subscription/sonnet").error ?? "", /without reading the file/);
});

test("usage-complete holds every harness that keeps a ledger to it, asked of the harness, not by name", () => {
  const inv = INVARIANTS.find((i) => i.id === "usage-complete");
  assert.ok(inv);
  const add = (harness: string, session: string) =>
    w.db
      .prepare(
        "INSERT INTO usage (at, harness, role, ticket, model, input, output, cache_read, cache_write, cost_usd, context_tokens, ms, session) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(nowMs(), harness, "coder", null, "m", 100, 10, 0, 0, 0, 0, 1, session);
  add("claude", "s-claude");
  add("grok", "s-grok"); // Grok Build's report is per turn and misses some calls: not held to one
  const what = inv.check(w.db, 0).map((v) => v.what);
  assert.equal(what.length, 1);
  assert.match(what[0] ?? "", /session s-claude/);
});

test("a one-shot given its configuration (the gate's Codex) runs on that one alone, and not at all while it's switched off or held", () => {
  fakeClaude({ is_error: false, result: "Looks right.", usage: {} }, 0);
  const argvFile = join(w.dir, "bin", "claude.argv");
  const argv = () => (existsSync(argvFile) ? readFileSync(argvFile, "utf8").split("\0") : []);
  const route = parseRoute("claude/subscription/haiku@low");
  const review = (cfg = w.cfg) =>
    runRole(
      {
        db: w.db,
        home: w.home,
        cfg: { ...cfg, routes: { "code-reviewer": ["claude/subscription/opus"] } },
        log: consoleLogger("t", "off"),
      },
      { role: "code-reviewer", task: "Review this change.", input: "", route, tools: ["read"], timeoutMs: 10_000 },
    );
  const ran = review();
  assert.equal(ran.ok, true, ran.error);
  assert.equal(ran.text, "Looks right.");
  assert.match(ran.ranOn, /^claude\/subscription\/haiku/);
  const a = argv();
  assert.equal(a[a.indexOf("--model") + 1], "haiku", "its model, not the role's");
  assert.equal(a[a.indexOf("--effort") + 1], "low");
  assert.equal(a[a.indexOf("--tools") + 1], "Read", "the tools it was given, not the role's");

  rmSync(argvFile);
  const off = review({ ...w.cfg, catalog: { connections: { "claude/subscription": { enabled: false } } } });
  assert.match(off.error ?? "", /^not run: .*claude\/subscription is switched off/);
  assert.equal(existsSync(argvFile), false, "nothing started");

  event(w.db, "agent:worker-x", "agent_exit", null, {
    code: 1,
    quick: true,
    why: `Claude AI usage limit reached|${Math.floor(nowMs() / 1000) + 3600}`,
    account: "claude/subscription",
  });
  const held = review();
  assert.match(held.error ?? "", /^not run: claude\/subscription is held/);
  assert.equal(existsSync(argvFile), false, "nothing started");

  const missing = runRole(ctx({}), {
    role: "code-reviewer",
    task: "Review this change.",
    input: "",
    route: parseRoute("codex/subscription/gpt-5.5"),
    timeoutMs: 10_000,
  });
  assert.match(missing.error ?? "", /^not run: Codex isn't installed/);
});
