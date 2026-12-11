// The Insights breakdown (src/usage/insights.ts): one fold of the usage ledger and the event log that every Insights card
// reads, for any scope. Ledgers are recorded through recordLedger and runs claimed and released through the real ticket
// functions, so the event log is the one production writes.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { event } from "../src/data/db.ts";
import type { Ledger } from "../src/harness/harness.ts";
import { systemZone } from "../src/lib/time.ts";
import { claim, createTicket, release } from "../src/tasks/tickets.ts";
import { formatWaste, InsightScopeError, insights, parseInsightScope, toolFamily, wasteOf, window } from "../src/usage/insights.ts";
import { recordContext, recordLedger, type Tags } from "../src/usage/ledger.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const tags = (o: Partial<Tags> = {}): Tags => ({
  epic: null,
  stream: null,
  repo: null,
  role: "coder",
  config: "claude/subscription/opus",
  connection: "claude/subscription",
  model: "opus",
  effort: "high",
  machine: "local",
  pr: null,
  kind: "run",
  harness: "claude",
  stage: null,
  workflow: null,
  ...o,
});

/** A run's ledger: one main-thread request per context size (each 4s long, 1s to the first token, 100 tokens out, one
 *  `pnpm` call of 2s after it), a compaction before the requests listed in `compacted`. */
function ledger(session: string, at0: number, contexts: number[], compacted: number[] = []): Ledger {
  const requests = contexts.map((c, i) => {
    const fresh = i === 0 || compacted.includes(i + 1) ? c - 10 : Math.max(0, c - (contexts[i - 1] ?? 0));
    return {
      seq: i + 1,
      parentTool: null,
      at: at0 + i * 10_000,
      ms: 4000,
      ttftMs: 1000,
      model: "claude-opus-5-5",
      input: 10,
      cacheWrite: fresh,
      cacheRead: c - 10 - fresh,
      output: 100,
      tools: 1,
      compacted: compacted.includes(i + 1),
    };
  });
  const tools = requests.map((r) => ({
    requestSeq: r.seq,
    parentTool: null,
    tool: "Bash",
    program: "pnpm",
    at: r.at + 4000,
    ms: 2000,
    ok: r.seq !== 2,
    argTokens: 50,
    resultTokens: 500,
  }));
  return { session, requests, tools };
}
const sum = (l: Ledger) => l.requests.reduce((a, r) => a + r.input + r.cacheRead + r.cacheWrite + r.output, 0);

test("a scope is key:value pairs over the ledger's tags; anything else says the grammar", () => {
  assert.deepEqual(parseInsightScope("stream:ui,role:coder,config:claude/subscription/opus@high", "30d"), {
    range: "30d",
    stream: "ui",
    role: "coder",
    config: "claude/subscription/opus@high",
  });
  assert.deepEqual(parseInsightScope("run:rd-k3x9qa#2", "all"), { range: "all", run: "rd-k3x9qa#2" });
  assert.deepEqual(parseInsightScope(undefined, undefined), { range: "7d" });
  for (const [s, r] of [
    ["colour:blue", "7d"],
    ["stream", "7d"],
    ["run:rd-k3x9qa", "7d"],
    ["day:yesterday", "7d"],
    ["", "forever"],
  ] as const)
    assert.throws(() => parseInsightScope(s, r), InsightScopeError, `${s} ${r}`);
  // Whole local days (the zone SQLite's 'localtime' reads), today included; a run or "all" is all time; a day is that day.
  const day = (d: string, t = "00:00") =>
    Temporal.PlainDate.from(d).toZonedDateTime({ timeZone: systemZone(), plainTime: Temporal.PlainTime.from(t) }).epochMilliseconds;
  const now = day("2026-12-03", "15:30");
  assert.equal(window(parseInsightScope("", "today"), now).since, day("2026-12-03"));
  assert.equal(window(parseInsightScope("", "7d"), now).since, day("2026-11-27"));
  assert.deepEqual(window(parseInsightScope("run:a#1", "7d"), now), { since: 0, until: null });
  assert.deepEqual(window(parseInsightScope("day:2026-12-01", "7d"), now), { since: day("2026-12-01"), until: day("2026-12-02") });
  assert.deepEqual(["Bash", "exec_command", "Agent", "Read", "Grep", "Edit", "apply_patch", "WebSearch"].map(toolFamily), [
    "shell",
    "shell",
    "subagents",
    "reading",
    "reading",
    "editing",
    "editing",
    "other",
  ]);
});

test("totals are the provider's; the composition's estimated shares add up to exactly what the windows held", () => {
  const at = Date.now() - 3_600_000;
  const a = ledger("sess-a", at, [20_000, 22_000, 30_000, 31_000]);
  const b = ledger("sess-b", at + 60_000, [15_000, 16_000]);
  recordLedger(w.db, "rd-aaaaaa", 1, a, tags({ stream: "ui" }));
  recordContext(
    w.db,
    "rd-aaaaaa",
    1,
    [
      { name: "role", tokens: 3000 },
      { name: "rules", tokens: 800, items: 4 },
      { name: "memory", tokens: 400 },
    ],
    tags({ stream: "ui" }),
    at,
  );
  recordLedger(
    w.db,
    "rd-bbbbbb",
    1,
    b,
    tags({ role: "shepherd", config: "claude/subscription/sonnet", model: "sonnet", effort: "medium", kind: "round" }),
  );

  const d = insights(w.db, parseInsightScope("", "7d"));
  assert.equal(d.totals.requests, 6);
  assert.equal(d.totals.runs, 2);
  assert.equal(d.totals.tokens, sum(a) + sum(b));
  assert.equal(d.totals.output, 600);
  assert.equal(d.totals.tools, 6);
  assert.equal(d.totals.toolsFailed, 2);
  assert.equal(d.totals.maxContext, 31_000);

  const part = (k: string) => d.composition.parts.find((p) => p.key === k)?.tokens ?? 0;
  const held = d.totals.input + d.totals.cacheRead + d.totals.cacheWrite;
  const estimated = d.composition.parts.filter((p) => p.estimated).reduce((x, p) => x + p.tokens, 0);
  assert.ok(Math.abs(estimated - held) <= 8, `the shares (${estimated}) add up to what the windows held (${held})`);
  assert.equal(part("output"), 600);
  assert.equal(d.composition.parts.find((p) => p.key === "output")?.estimated, false, "output is exact");
  // The starting context: Radar's sections from run_context, the harness's the rest of the first window.
  assert.equal(part("harness"), (20_000 - 4200) * 4 + 15_000 * 2);
  assert.deepEqual([part("prompt"), part("rules"), part("memory")], [3000 * 4, 800 * 4, 400 * 4]);
  assert.ok(part("tools") > 0 && part("answers") > 0, "tool results and answers are carried forward");

  const slice = (k: string) => d.timing.find((x) => x.key === k)?.ms ?? 0;
  assert.deepEqual([slice("ttft"), slice("model"), slice("tool:shell")], [6000, 18_000, 12_000]);
  assert.deepEqual(
    d.rankings.stream.map((r) => r.key),
    ["ui", "general"],
  );
  assert.deepEqual(
    d.rankings.config.map((r) => r.key),
    ["claude/subscription/opus@high", "claude/subscription/sonnet@medium"],
  );
  assert.deepEqual(
    d.rankings.program.map((r) => [r.key, r.calls, r.failed]),
    [["pnpm", 6, 2]],
  );
  assert.deepEqual(d.rankings.section.map((r) => r.key).sort(), ["memory", "role", "rules"]);
  assert.equal(d.heatmap.length, 56);
  // Every token on the day it was used, once. Not all on today's row: an hour ago is yesterday just after midnight.
  assert.equal(
    d.byDay.reduce((x, r) => x + r.tokens, 0),
    d.totals.tokens,
    "the days' rows add up to the totals",
  );
  assert.equal(d.runs.length, 2);
  assert.equal(d.run, null, "more than one run: no single run's detail");

  // Filters narrow every number; General is the rows with no stream.
  assert.equal(insights(w.db, parseInsightScope("stream:general", "7d")).totals.requests, 2);
  assert.equal(insights(w.db, parseInsightScope("role:coder,config:claude/subscription/opus@high", "7d")).totals.requests, 4);
  assert.equal(
    insights(w.db, parseInsightScope("config:claude/subscription/opus", "7d")).totals.requests,
    0,
    "a configuration without effort is another one",
  );
  assert.equal(insights(w.db, parseInsightScope("stream:ui,role:shepherd", "7d")).totals.tokens, 0);
});

test("one run: its window against the model's, markers for compactions, the biggest jump, rounds and the gate, and its timeline", () => {
  const t = createTicket(w.db, "human:me", { title: "Search filters" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, 600_000);
  event(w.db, "agent:shepherd", "pr_round", t.id, { pr: "acme/app#12", round: 1, items: ["check:test", "thread:abc"] });
  event(w.db, "radar", "gate", t.id, { status: "passed", blocking: 0 });
  const at = Date.now() + 5000;
  const l = ledger("sess-run", at, [20_000, 21_000, 35_000, 12_000, 13_000], [4]);
  recordLedger(w.db, t.id, epoch, l, tags({ kind: "round", pr: "acme/app#12" }));
  release(w.db, `agent:worker-${t.id}`, t.id, epoch, { to: "review" });

  const d = insights(w.db, parseInsightScope(`ticket:${t.id}`, "all"));
  assert.ok(d.run, "a ticket with one run shows that run");
  const run = d.run;
  assert.equal(run.requests.length, 5);
  assert.equal(run.config, "claude/subscription/opus@high");
  assert.ok((run.window ?? 0) >= 200_000, "the model's window, from the harness's catalog");
  // No harness setting says where it compacts; the ledger saw this configuration compact after a 35k window.
  assert.deepEqual([run.compactAt, run.compactSource], [35_000, "observed"], "the headroom is where it was seen to compact, not invented");
  assert.equal(run.current?.context, 13_000);
  const now = run.current?.parts.reduce((a, p) => a + p.tokens, 0) ?? 0;
  assert.ok(Math.abs(now - 13_000) <= 4, "what the last window held adds up to it");
  assert.deepEqual(run.markers.map((m) => m.kind).sort(), ["compaction", "jump", "review", "round"]);
  assert.match(run.markers.find((m) => m.kind === "jump")?.label ?? "", /\+14,000 tokens/);
  assert.equal(run.markers.find((m) => m.kind === "compaction")?.seq, 4);
  assert.match(run.markers.find((m) => m.kind === "round")?.label ?? "", /round 1 on acme\/app#12 \(2 findings\)/);
  assert.match(run.markers.find((m) => m.kind === "review")?.label ?? "", /review gate: passed/);
  assert.equal(run.strip.filter((s) => s.kind === "model").length, 5);
  assert.equal(run.strip.filter((s) => s.kind === "tool").length, 5);
  assert.equal(run.strip[0]?.kind, "setup", "claim to first request");
  assert.ok(run.releasedAt != null);
  assert.deepEqual(insights(w.db, parseInsightScope(`run:${t.id}#${epoch}`, "7d")).run?.requests.length, 5, "or named by run");
});

test("waste: runs that bought nothing, each once under the first reason that fits", () => {
  const at = Date.now() - 7_200_000;
  const runs: { id: string; tokens: number }[] = [];
  const run = (title: string, kind: string, end: (id: string, epoch: number) => void) => {
    const t = createTicket(w.db, "human:me", { title });
    const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, 600_000);
    const l = ledger(`sess-${t.id}`, at + runs.length * 100_000, [10_000 + runs.length * 1000, 12_000 + runs.length * 1000]);
    recordLedger(w.db, t.id, epoch, l, tags({ kind }));
    end(t.id, epoch);
    runs.push({ id: t.id, tokens: sum(l) });
  };
  run("Reaped", "run", (id, epoch) => {
    event(w.db, `agent:worker-${id}`, "handback_pending", id, { epoch, handoff: "Done." });
    release(w.db, "conductor", id, epoch, { to: "todo", error: "lease expired: the worker stopped sending heartbeats" });
  });
  run("Limit", "run", (id, epoch) =>
    release(w.db, "conductor", id, epoch, { to: "todo", error: "Claude AI usage limit reached|1796400000", agentDown: true }),
  );
  run("Rerun", "round", (id, epoch) => {
    event(w.db, "radar", "pr_rerun", id, { pr: "acme/app#3", checks: ["test"] });
    release(w.db, `agent:worker-${id}`, id, epoch, { to: "review" });
  });
  run("Reply only", "round", (id, epoch) => release(w.db, `agent:worker-${id}`, id, epoch, { to: "review" }));
  run("Pushed", "round", (id, epoch) => {
    event(w.db, "radar", "pr_pushed", id, { pr: "acme/app#4", from: "a", to: "b" });
    release(w.db, `agent:worker-${id}`, id, epoch, { to: "review" });
  });
  run("Fine", "run", (id, epoch) => release(w.db, `agent:worker-${id}`, id, epoch, { to: "review" }));

  const s = parseInsightScope("", "7d");
  const x = wasteOf(w.db, s, window(s));
  assert.deepEqual(Object.fromEntries(x.reasons.map((r) => [r.reason, r.runs])), { reaped: 1, infra: 1, rerun: 1, nocommits: 1 });
  assert.deepEqual(
    x.top.map((r) => r.ticket).sort(),
    runs
      .slice(0, 4)
      .map((r) => r.id)
      .sort(),
    "a round that pushed and a run that finished aren't waste",
  );
  assert.equal(
    x.tokens,
    runs.slice(0, 4).reduce((a, r) => a + r.tokens, 0),
  );
  assert.ok(x.share != null && Math.abs(x.share - x.tokens / runs.reduce((a, r) => a + r.tokens, 0)) < 1e-9);
  assert.match(x.top.find((r) => r.reason === "infra")?.why ?? "", /usage limit/);
  assert.deepEqual(insights(w.db, s).waste, x, "the Insights card is the same fold");
  const text = formatWaste(x);
  assert.match(text, /reaped after a hand-back/);
  assert.match(text, /on 4 runs that bought nothing/);
  assert.match(formatWaste(wasteOf(w.db, parseInsightScope("role:nobody", "7d"), window(s))), /^no waste found/);
});

test("each harness's shell tool counts as shell commands, Grok Build's included", () => {
  for (const t of ["Bash", "shell", "exec_command", "local_shell", "run_terminal_cmd", "run_terminal_command"])
    assert.equal(toolFamily(t), "shell", t);
  assert.equal(toolFamily("mcp__x__y"), "other");
});
