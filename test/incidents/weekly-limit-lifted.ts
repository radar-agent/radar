import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

const WEEKLY = "You've hit your weekly limit · resets Dec 3 at 11pm (America/Los_Angeles)";

export default {
  id: "weekly-limit-lifted",
  incident: "2026-11-30: a weekly limit held every worker until Dec 3 though the person had reset their usage that morning.",
  start: { start: "2026-11-30T17:00:00Z" },
  async run(sim) {
    for (const i of [1, 2, 3, 4]) sim.ticket(`work ${i}`);
    for (const id of await sim.nextStart()) sim.end(id, { exit: 1, why: WEEKLY });
    assert.deepEqual(await sim.run("50m"), [], "held: the limit is in force");
    // Still in force at the first probe: one worker tries, dies in a second, and the hold goes on.
    const probe = await sim.nextStart("15m");
    assert.equal(probe.length, 1, "one probe, not three");
    sim.end(probe[0] as string, { exit: 1, why: WEEKLY });
    assert.equal(sim.get(probe[0] as string).attempts, 0, "the probe cost its ticket nothing");
    assert.deepEqual(await sim.run("50m"), []);
    // Lifted before the next probe (the person reset their usage): the probe keeps going, then the rest start.
    const lifted = await sim.nextStart("15m");
    assert.equal(lifted.length, 1);
    sim.advance("30s");
    const rest = await sim.run("2m", "10s");
    assert.equal(rest.length, 2, "once the probe is going, the others follow");
    assert.equal(sim.running().length, 3);
  },
} satisfies Incident;
