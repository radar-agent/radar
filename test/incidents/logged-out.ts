import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

const OUT = "Not logged in · Please run /login";

export default {
  id: "logged-out",
  incident: '2026-11-28 06:58Z: after an account switch every worker died in a second with "Not logged in"; each death spent an attempt.',
  start: { start: "2026-11-28T06:58:00Z", maxWorkers: 3 },
  async run(sim) {
    const ids = ["a", "b", "c"].map((x) => sim.ticket(`Work ${x}`).id);
    const started = await sim.tick();
    sim.end(started[0] as string, { exit: 1, why: OUT });
    for (const id of started.slice(1)) sim.end(id, { exit: 1, why: OUT });
    assert.deepEqual(await sim.run("9m"), [], "held: one lost login is enough to know");
    const probe = await sim.nextStart("5m");
    assert.equal(probe.length, 1, "one tries again after the hold");
    sim.end(probe[0] as string, { exit: 1, why: OUT });
    assert.deepEqual(await sim.run("5m"), [], "still logged out: held again");
    sim.resume(); // the person logged in and said so
    assert.equal((await sim.tick()).length, 1, "one goes first");
    sim.advance("10s");
    assert.equal((await sim.tick()).length, 0, "while it might still die in its first seconds, it's alone");
    sim.advance("15s");
    assert.equal((await sim.tick()).length, 2, "it got going (past the quick-crash window): the rest start");
    for (const id of ids) assert.equal(sim.get(id).attempts, 0, `${id}: no attempts spent on a lost login`);
  },
} satisfies Incident;
