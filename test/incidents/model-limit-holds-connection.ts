import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

// Grok Build on a Cursor plan, when the plan's usage for one model is gone: the others (Auto, Composer) still run.
const OUT =
  "Increase limits for faster responses: You're out of usage. Switch to Auto or Composer 2.5, or ask your admin to increase your limit to continue.";
const GROK = "grok/cursor/grok-4.7@high";
const COMPOSER = "grok/cursor/composer-2.5@medium";

export default {
  id: "model-limit-holds-connection",
  incident:
    "2026-12-15: one model on a Cursor plan ran out of usage and its message said to switch to another model. Radar held " +
    "the whole connection, so work moved off the plan entirely though its other models still worked, and a probe on it " +
    "went to the exhausted model again every hour.",
  start: {
    start: "2026-12-15T10:00:00Z",
    maxWorkers: 3,
    poolSize: 4,
    routes: { "*": [GROK, COMPOSER, "claude/subscription/opus"] },
    catalog: { models: { "grok/cursor/grok-4.7": { enabled: true }, "grok/cursor/composer-2.5": { enabled: true } } },
  },
  async run(sim) {
    for (const x of ["a", "b", "c", "d", "e", "f"]) sim.ticket(`Task ${x}`);
    const routeOf = (id: string) =>
      (sim.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC LIMIT 1").get(id) as { route: string }).route;
    const lastHold = () => {
      const r = sim.db.prepare("SELECT payload FROM events WHERE kind = 'workers_held' ORDER BY seq DESC LIMIT 1").get() as
        | { payload: string }
        | undefined;
      return r ? (JSON.parse(r.payload) as { account: string; model?: string }) : null;
    };
    const first = await sim.tick();
    assert.deepEqual(first.map(routeOf), [GROK, GROK, GROK], "every role starts on its first configuration");
    sim.end(first[0] as string, { exit: 1, why: OUT, ms: 4_700 });
    const next = await sim.tick();
    assert.deepEqual(next.map(routeOf), [COMPOSER], "the next start stays on the plan, on a model that still has usage");
    assert.deepEqual([lastHold()?.account, lastHold()?.model], ["grok/cursor", "grok-4.7"], "the hold is on that model alone");
    // The other two runs on the exhausted model meet it too; their tickets go to the plan's other model.
    for (const id of first.slice(1)) sim.end(id, { exit: 1, why: OUT, ms: 5_100 });
    const moved = await sim.tick();
    assert.deepEqual(moved.map(routeOf), [COMPOSER, COMPOSER], "still on the plan");
    // The model's message names no reset, so its hold is half an hour. Past it, with room for two, one goes to the
    // model first and the other to the plan's model that works, until that one has got going.
    sim.advance("31m");
    for (const id of moved) sim.end(id, { done: true });
    const after = await sim.tick();
    assert.deepEqual(after.map(routeOf), [GROK, COMPOSER], "one worker tries the exhausted model again; the rest don't wait on it");
  },
} satisfies Incident;
