import assert from "node:assert/strict";
import { situation } from "../../src/context/situation.ts";
import type { Incident } from "../sim.ts";

const LIMIT = "You've hit your 5-hour limit · resets 11pm (America/Los_Angeles)";
const PI = "pi/openrouter/deepseek/deepseek-v4.1-flash";
const CLAUDE = "claude/subscription/opus";

export default {
  id: "claude-limit-falls-to-pi",
  incident:
    "2026-11-30: a Claude limit held every worker though pi with OpenRouter was set up and could have taken the work (the person asked for fallback).",
  start: {
    start: "2026-11-30T18:00:00Z",
    routes: { "*": ["claude/subscription/opus", "pi/openrouter/deepseek/deepseek-v4.1-flash"] },
    catalog: { models: { "pi/openrouter/deepseek/deepseek-v4.1-flash": { enabled: true } } },
  },
  async run(sim) {
    for (const i of [1, 2, 3, 4, 5]) sim.ticket(`work ${i}`);
    const first = await sim.nextStart();
    assert.equal(first.length, 3);
    const routeOf = (id: string) =>
      (sim.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC LIMIT 1").get(id) as { route: string }).route;
    assert.deepEqual(first.map(routeOf), [CLAUDE, CLAUDE, CLAUDE], "Claude first, as the routes say");
    // Claude hits its limit: those three go back to the queue, costing nothing, and restart on pi.
    for (const id of first) sim.end(id, { exit: 1, why: LIMIT });
    const next = await sim.nextStart("2m");
    assert.equal(next.length, 3, "pi has never failed: all three restart on it at once");
    assert.deepEqual(next.map(routeOf), [PI, PI, PI]);
    assert.ok(
      first.every((id) => sim.get(id).attempts === 0),
      "the limit cost no attempts",
    );
    // The lead's briefing says which connection is held, not that nothing starts, and what each role starts on now.
    const brief = situation({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, available: sim.c.available });
    assert.match(brief, /claude\/subscription hit a usage limit \(.*?\): nothing starts on it until/);
    assert.doesNotMatch(brief, /no workers are starting/);
    assert.match(brief, /Starting now, by role: [^\n]*coder → pi\/openrouter\/deepseek\/deepseek-v4\.1-flash \(a fallback\)/);
    // Now pi's provider fails too: both accounts held, nothing more starts.
    for (const id of next) sim.end(id, { exit: 1, why: "OpenRouter: You've hit your limit · resets 11pm (America/Los_Angeles)" });
    assert.deepEqual(await sim.run("20m"), [], "every route held: work waits");
  },
} satisfies Incident;
