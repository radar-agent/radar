import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

// Claude Code's words at a 5-hour limit, with the reset half an hour after the first worker meets it.
const LIMIT = "You've hit your 5-hour limit · resets 9:40pm (UTC)";

export default {
  id: "hold-ends-two-start",
  incident:
    "2026-12-13: when a connection's hold ended, workers that had started before it were still running. No worker went " +
    "first while they ran; when one of them ended well, it read as the connection working again, and the waiting " +
    "workers all started together instead of one going first.",
  start: { start: "2026-12-13T21:00:00Z", maxWorkers: 3 },
  async run(sim) {
    for (const x of ["a", "b", "c", "d", "e"]) sim.ticket(`Task ${x}`);
    const [a, b, c] = await sim.tick();
    assert.ok(a && b && c, "three start");
    sim.advance("10m");
    sim.end(a, { exit: 1, why: LIMIT });
    assert.deepEqual(await sim.run("29m"), [], "held until the reset");
    sim.advance("1m");
    // At the reset b and c, from before the limit, are still running. b ends well ten seconds after it.
    const atReset = await sim.tick();
    sim.advance("10s");
    sim.end(b, { done: true });
    const afterB = await sim.tick();
    assert.deepEqual(
      [atReset.length, afterB.length],
      [1, 0],
      "one worker goes first at the reset, and a run from before the limit ending isn't it getting going",
    );
    sim.advance("30s");
    sim.end(c, { done: true });
    assert.equal((await sim.tick()).length, 2, "the probe got going: the rest start");
  },
} satisfies Incident;
