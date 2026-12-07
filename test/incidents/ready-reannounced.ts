import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

const N = [140, 141, 142];

export default {
  id: "ready-reannounced",
  incident:
    "Every approved PR was announced 'ready for you to merge' again after each push to the base: GitHub resets every open " +
    "PR's mergeability to UNKNOWN, which read as not settled, and the next read flipped back to settled and announced it again.",
  start: { start: "2026-12-05T09:00:00Z" },
  async run(sim) {
    for (const n of N) sim.pr(n, { reviewDecision: "APPROVED" });
    assert.deepEqual(
      sim.sync().settled,
      N.map((n) => `acme/app#${n}`),
      "each is announced once",
    );

    // A push to main: GitHub works mergeability out again for every open PR.
    sim.advance("5m");
    for (const n of N) sim.pr(n, { reviewDecision: "APPROVED", mergeable: "UNKNOWN", mergeState: "UNKNOWN" });
    assert.deepEqual(sim.sync().settled, [], "mergeability being worked out is no news");
    sim.advance("5m");
    for (const n of N) sim.pr(n, { reviewDecision: "APPROVED" });
    assert.deepEqual(sim.sync().settled, [], "nor is it coming back the same");

    // A check re-run on the same head: pending, then green again, is still the same ready PR.
    sim.advance("5m");
    sim.pr(140, { reviewDecision: "APPROVED", checks: [{ name: "test", state: "pending", url: null }], updatedAt: "2026-12-05T09:15:00Z" });
    sim.sync();
    sim.advance("5m");
    sim.pr(140, { reviewDecision: "APPROVED", updatedAt: "2026-12-05T09:20:00Z" });
    assert.deepEqual(sim.sync().settled, [], "the same head, ready again, isn't announced twice");
    assert.equal(sim.count("pr_settled"), N.length);

    // A new head that is ready again is news.
    sim.advance("5m");
    sim.pr(141, { reviewDecision: "APPROVED", headSha: "bbb222", updatedAt: "2026-12-05T09:25:00Z" });
    assert.deepEqual(sim.sync().settled, ["acme/app#141"]);
  },
} satisfies Incident;
