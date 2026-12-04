import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

const LIMIT = "You've hit your 5-hour limit · resets 7:40pm (America/Denver)";

export default {
  id: "usage-limit-burst",
  incident:
    "2026-11-28, 02:44–03:04Z: every worker died in 1.5s on Claude Code's 5-hour limit. Read as a crash, the conductor held ten " +
    "minutes, started three workers at each hold's end, spent their attempts and parked five tickets. Claude Code's \"7:40pm\" was " +
    "03:40Z on the agent's clock while Node's zone data put the zone an hour off it (02:40Z), so the reset also read as already past.",
  // 03:04Z: 36 minutes before the agent's 7:40pm (03:40Z by its clock); by Node's data (02:40Z), 24 minutes past it.
  start: { start: "2026-11-28T03:04:00Z", maxWorkers: 3 },
  async run(sim) {
    const ids = ["a", "b", "c", "d", "e"].map((x) => sim.ticket(`Invariant ${x}`).id);
    const first = await sim.tick();
    assert.equal(first.length, 3);
    for (const id of first) sim.end(id, { exit: 1, why: LIMIT });
    assert.deepEqual(await sim.run("35m"), [], "nothing starts until the limit resets at 03:40Z");
    for (const id of ids) {
      assert.equal(sim.get(id).attempts, 0, `${id}: the agent being down isn't the ticket's attempt`);
      assert.equal(sim.get(id).status, "todo", `${id}: nobody parked`);
    }
    const probe = await sim.nextStart("10m");
    assert.equal(probe.length, 1, "after the reset, one worker goes first");
    sim.end(probe[0] as string, { done: true });
    assert.equal((await sim.tick()).length, 3, "it got going, so the rest start");
  },
} satisfies Incident;
