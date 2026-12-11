import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Harness, RunResult } from "../../src/harness/harness.ts";
import { recordUsage, runRole } from "../../src/harness/index.ts";
import { makeHarness } from "../../src/harness/registry.ts";
import { instant } from "../../src/lib/time.ts";
import { insights, parseInsightScope } from "../../src/usage/insights.ts";
import { usageReport } from "../../src/usage/report.ts";
import type { Incident, Sim } from "../sim.ts";

const GROK = "grok/cursor/grok-4.7@high";
const PI = "pi/openrouter/deepseek/deepseek-v4.1-flash";
const CLAUDE = "claude/subscription/opus";
const WORKER_SESSION = "0a1b2c3d-0000-4000-8000-00000000a001";
const LEAD_CLAUDE = "0a1b2c3d-0000-4000-8000-00000000b001";
const LEAD_GROK = "0a1b2c3d-0000-4000-8000-00000000b002";

/** Grok Build's own usage report of a session (its shape, Grok Build 2.0.9): one entry per turn, input counting its
 *  cache reads. */
function grokReport(sim: Sim, session: string, turns: { at: number; input: number; cached: number; output: number }[]) {
  const dir = join(sim.w.dir, "grok-home", "agent-host", "sessions", session);
  mkdirSync(dir, { recursive: true });
  const t = turns.map((x, i) => ({
    turnNumber: i + 1,
    endedAt: instant(x.at).toString(),
    turnId: `turn-${i + 1}`,
    inputTokens: x.input + x.cached,
    outputTokens: x.output,
    cachedReadTokens: x.cached,
    cacheCreationTokens: 0,
    reasoningTokens: Math.floor(x.output / 2),
    totalTokens: x.input + x.cached + x.output,
    modelCalls: 3,
    turnCount: 1,
    primaryModelId: "grok-4.7",
  }));
  writeFileSync(
    join(dir, "usage.json"),
    JSON.stringify({ sessionId: session, updatedAt: instant(turns.at(-1)?.at ?? 0).toString(), turns: t }),
  );
  return { GROK_HOME: join(sim.w.dir, "grok-home") };
}

/** A harness that answers a one-shot and reports no requests of its own (pi, Codex): what an inbox question ran on. */
const quiet = (session: string): Harness => ({
  name: "pi",
  available: () => true,
  runHeadless: (): RunResult => ({
    ok: true,
    text: "Merge it once CI is green.",
    usage: { input: 4000, output: 300, cacheRead: 20_000, cacheWrite: 0, costUsd: 0.01 },
    model: "deepseek-v4.1-flash",
    ms: 9000,
    session,
  }),
  // pi's telemetry (Radar's extension): the run's one model request, matching its totals.
  ledger: (_cwd, s) => ({
    session: s,
    harness: "pi",
    requests: [
      {
        seq: 1,
        parentTool: null,
        at: Date.now() - 9000,
        ms: 9000,
        ttftMs: null,
        model: "deepseek-v4.1-flash",
        input: 4000,
        cacheRead: 20_000,
        cacheWrite: 0,
        output: 300,
        tools: 0,
        compacted: false,
      },
    ],
    tools: [],
  }),
  interactiveCommand: () => [],
  streamCommand: () => ({ argv: [], parse: () => null }),
});

export default {
  id: "usage-unattributed",
  incident:
    "2026-12-04: Insights showed Radar (the lead) as most of the spend: Grok, pi and Codex runs never reached the ledger, the lead's Grok sessions after two switches were counted nowhere, inbox questions counted as Radar's session, and a 7-day window set the lead's fortnight against three days of workers.",
  start: {
    start: "2026-12-02T16:00:00Z",
    maxWorkers: 1,
    routes: { "*": [GROK] },
    catalog: { models: { "grok/cursor/grok-4.7": { enabled: true }, [PI]: { enabled: true } } },
  },
  async run(sim) {
    // Radar's conversation on Claude Code, noted as `radar lead` starts it.
    sim.leadStarts(LEAD_CLAUDE, CLAUDE);
    // A coder's run on Grok Build: its report is Grok's per-turn usage.json.
    const a = sim.ticket("Sidebar collapses on narrow screens");
    assert.deepEqual(await sim.nextStart(), [a.id]);
    const t0 = sim.now();
    sim.advance("10m");
    const env = grokReport(sim, WORKER_SESSION, [
      { at: t0 + 120_000, input: 9000, cached: 40_000, output: 1200 },
      { at: t0 + 480_000, input: 3000, cached: 90_000, output: 800 },
    ]);
    const ledger = makeHarness(sim.c.cfg, "grok").ledger?.(sim.w.clone, WORKER_SESSION, { env }) ?? null;
    assert.ok(ledger, "Grok Build's adapter reads its usage report");
    await sim.report(a.id, {
      usage: { input: 12_000, output: 2000, cacheRead: 130_000, cacheWrite: 0, costUsd: 0 },
      session: WORKER_SESSION,
      model: "grok-4.7",
      ledger,
    });

    // A coder's run on pi, which keeps no per-request report: one summary row, with every tag.
    (sim.c.cfg as { routes: Record<string, string[]> }).routes = { "*": [PI] };
    const b = sim.ticket("Retry flaky upload test");
    assert.deepEqual(await sim.nextStart(), [b.id]);
    sim.advance("5m");
    await sim.report(b.id, {
      usage: { input: 50_000, output: 4000, cacheRead: 0, cacheWrite: 0, costUsd: 0.02 },
      model: "deepseek-v4.1-flash",
    });

    // Radar on Claude Code hits its limit and switches to Grok Build: a note for the session it starts there too.
    sim.advance("20m");
    sim.leadSwitched(CLAUDE, GROK, "You've hit your 5-hour limit · resets 9:10am (America/Los_Angeles)");
    sim.leadStarts(LEAD_GROK, GROK);
    const l0 = sim.now();
    sim.advance("15m");
    grokReport(sim, LEAD_GROK, [
      { at: l0 + 60_000, input: 20_000, cached: 0, output: 900 },
      { at: l0 + 600_000, input: 2500, cached: 21_000, output: 400 },
    ]);
    const fold = sim.foldLead(env);
    assert.equal(fold.requests, 2, "the Grok lead's two turns are folded");

    // The person asks Radar about an inbox item: a one-shot run as the lead's role, not Radar's session.
    runRole(
      { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, harness: quiet("0a1b2c3d-0000-4000-8000-00000000c001") },
      { role: "lead", task: "The person asks about an inbox item.", input: "Their question: merge it?" },
    );
    // And a run that recorded no role (nothing Radar could pin).
    recordUsage(
      sim.db,
      "codex",
      "",
      null,
      { usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, costUsd: 0 }, model: null, ms: 4000 },
      0,
    );

    const d = insights(sim.db, parseInsightScope(undefined, "7d"));
    const config = Object.fromEntries(d.rankings.config.map((r) => [r.key, r.tokens]));
    assert.equal(config[GROK], 12_000 + 130_000 + 2000 + 22_500 + 21_000 + 1300, "the Grok worker and the Grok lead, at their tokens");
    assert.equal(config[PI], 54_000, "the pi run, from its usage");
    const role = Object.fromEntries(d.rankings.role.map((r) => [r.key, r.tokens]));
    assert.equal(role.coder, 144_000 + 54_000, "both workers count as coders");
    assert.equal(role.lead, 22_500 + 21_000 + 1300 + 24_300, "the Grok lead's session and the inbox question run as the lead's role");
    assert.equal(role["(unattributed)"], 1100, "a run with no role is Unattributed, not the lead");
    const kinds = Object.fromEntries(
      (
        sim.db.prepare("SELECT kind, SUM(input + cache_read + cache_write + output) AS t FROM requests GROUP BY kind").all() as {
          kind: string;
          t: number;
        }[]
      ).map((r) => [r.kind, r.t]),
    );
    assert.equal(kinds.lead, 22_500 + 21_000 + 1300, "only Radar's own session is kind lead");
    assert.equal(kinds.oneshot, 24_300 + 1100, "the inbox question is a one-shot");
    assert.ok(d.unattributed.share && d.unattributed.share > 0, "the unattributed share is shown");
    assert.equal(d.unattributed.fields.find((f) => f.field === "role")?.tokens, 1100);
    assert.equal(d.totals.fresh, d.totals.input + d.totals.cacheWrite + d.totals.output, "fresh tokens apart from cache reads");

    // A window reaching before the ledger covers everything starts where it does, and says so.
    const month = insights(sim.db, parseInsightScope(undefined, "30d"));
    assert.ok(month.coverage != null && month.since === month.coverage, "30 days reach before the first run: the page starts at coverage");
    assert.ok(month.gaps.some((g) => /the ledger covers every run/.test(g)));
    assert.ok(usageReport(sim.db, "role", { since: 0 }).coverage != null, "radar usage says so too");

    // The conductor keeps ticking in production: its sweep closes the finished workers' panes.
    await sim.tick();
  },
} satisfies Incident;
