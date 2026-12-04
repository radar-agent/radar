import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

export default {
  id: "pr-refresh-storm",
  incident:
    '2026-11-27: #111, #108, #106, #109 and #110 each logged three "rounds" (a check finishing, a bot comment) while their round ' +
    "waited for a worker, and stepped back as not converging. No worker had run a single round.",
  start: { start: "2026-11-28T06:09:00Z" },
  async run(sim) {
    const lint = (state: "pending" | "fail" | "pass") => ({ name: "lint", state, url: null });
    sim.pr(111, { checks: [lint("fail")], updatedAt: "2026-11-28T06:09:00Z" });
    assert.deepEqual(sim.sync().queued, ["acme/app#111"]);
    // Five reads while the round waits: checks re-run, a bot comments, the head stays.
    for (const [i, extra] of ["e2e", "build", "coverage", "docs", "types"].entries()) {
      sim.advance("5m");
      sim.pr(111, {
        checks: [lint("fail"), { name: extra, state: i % 2 ? "pass" : "pending", url: null }],
        updatedAt: `2026-11-28T06:${14 + 5 * i}:00Z`,
      });
      sim.sync();
    }
    assert.equal(sim.count("pr_round"), 0, "no worker has run a round");
    assert.equal(sim.stepBacks().length, 0, "so nothing to step back from");
    assert.equal(sim.get(sim.prTicket(111) as string).status, "todo", "the one round is still waiting for a worker");
  },
} satisfies Incident;
