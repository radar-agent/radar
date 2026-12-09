import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

// Codex's words when the workspace's spend cap is reached: no reset time, and nothing lifts it but the person.
const CAP = "You hit your spend cap set in your workspace. Increase your spend cap to continue.";

export default {
  id: "spend-cap-probes-back-off",
  incident:
    "2026-12-08: Codex at its workspace spend cap and Grok out of usage, neither saying when it resets, were let through every 30 minutes and failed the same way each time.",
  start: { start: "2026-12-08T23:30:00Z", routes: { "*": ["codex/subscription/gpt-6.2-sol"] } },
  async run(sim) {
    const id = sim.ticket("work").id;
    assert.deepEqual(await sim.nextStart(), [id]);
    sim.end(id, { exit: 1, why: CAP });

    // No stated reset: the first hold is LIMIT_HOLD_MS, then one probe.
    assert.deepEqual(await sim.run("29m"), [], "held");
    assert.deepEqual(await sim.nextStart("5m"), [id], "the probe after the first hold");
    sim.end(id, { exit: 1, why: CAP });

    // The probe met the cap again: the next hold is twice as long.
    assert.deepEqual(await sim.run("58m"), [], "held twice as long after a probe met the cap");
    assert.deepEqual(await sim.nextStart("5m"), [id], "the second probe, an hour on");
    sim.end(id, { exit: 1, why: CAP });
    assert.deepEqual(await sim.run("118m"), [], "and twice as long again");

    // The person raises the cap and resumes: work starts at once, and the limit cost the ticket no attempt.
    sim.resume();
    assert.deepEqual(await sim.nextStart("2m"), [id]);
    assert.equal(sim.get(id).attempts, 0);
    sim.end(id, { done: true });
  },
} satisfies Incident;
