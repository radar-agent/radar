import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

const LOST = "Not logged in · Please run /login";

export default {
  id: "hold-lifted-by-older-run",
  incident:
    "2026-12-13, 22:03Z: Claude Code's login was lost and its connection held. A worker that had started on it seventeen " +
    "minutes earlier ended well a minute later, and that read as the connection working: the hold was gone until the " +
    "next run met the lost login.",
  start: { start: "2026-12-13T21:46:00Z", maxWorkers: 2 },
  async run(sim) {
    for (const x of ["a", "b", "c", "d"]) sim.ticket(`Task ${x}`);
    const [a, b] = await sim.tick();
    assert.ok(a && b);
    sim.advance("17m");
    sim.end(a, { exit: 1, why: LOST });
    sim.advance("45s");
    sim.end(b, { done: true });
    assert.deepEqual(await sim.run("9m"), [], "a run from before the login was lost ending well doesn't show it's back");
    const probe = await sim.nextStart("5m");
    assert.equal(probe.length, 1, "once the hold ends, one worker tries");
  },
} satisfies Incident;
