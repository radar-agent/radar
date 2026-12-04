import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

const LIMIT = "You've hit your 5-hour limit · resets 1am (America/Los_Angeles)";

export default {
  id: "limit-mid-run",
  incident:
    "2026-11-28 06:26–06:28Z: during a usage-limit hold, a worker that had run 22 minutes hit the limit too. Not being a quick " +
    "death, it lifted the hold, and three workers started straight into the limit.",
  start: { start: "2026-11-28T06:10:00Z", maxWorkers: 3, poolSize: 4 },
  async run(sim) {
    const long = ["a", "b"].map((x) => sim.ticket(`Long ${x}`).id);
    const started = await sim.tick();
    assert.equal(started.length, 2);
    for (const x of ["c", "d", "e"]) sim.ticket(`Queued ${x}`);
    sim.advance("16m"); // the two have been working a quarter of an hour when the limit hits
    sim.end(long[0] as string, { exit: 1, why: LIMIT, ms: 960_000, usd: 5.8 });
    assert.deepEqual(await sim.run("1m", "10s"), [], "a limit hit mid-run is still the limit: hold");
    sim.advance("2m");
    sim.end(long[1] as string, { exit: 1, why: LIMIT, ms: 1_100_000, usd: 7.1 });
    assert.deepEqual(await sim.run("30m", "1m"), [], "the second one dying the same way doesn't lift the hold");
    for (const id of long) assert.equal(sim.get(id).attempts, 0, `${id}: the limit, not the ticket`);
  },
} satisfies Incident;
