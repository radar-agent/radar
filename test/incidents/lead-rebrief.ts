import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

export default {
  id: "lead-rebrief",
  incident:
    "2026-11-27: after step-backs the lead re-briefed rounds on two PRs with a fixed scope and a " +
    "stopping rule; the next read replaced each brief with the generic round text, dropping the scope and the step to remove AI trailers.",
  start: { start: "2026-11-28T05:00:00Z" },
  async run(sim) {
    sim.pr(102, { checks: [{ name: "e2e", state: "fail", url: null }] });
    sim.sync();
    const t = sim.prTicket(102) as string;
    const scope =
      "Scope: fix only the e2e timeout in holds.spec.ts. Also rewrite the last 3 commits without their Co-Authored-By trailers. Stop after that.";
    sim.rebrief(t, scope);
    for (let i = 1; i <= 3; i++) {
      sim.advance("4m");
      sim.pr(102, {
        checks: [
          { name: "e2e", state: "fail", url: null },
          { name: `lint${i}`, state: "pass", url: null },
        ],
        updatedAt: `2026-11-28T05:0${4 * i}:00Z`,
      });
      sim.sync();
    }
    const brief = sim.get(t).brief;
    assert.ok(brief.startsWith(scope), "the lead's scope stands, word for word");
    assert.equal(brief.split("<!-- radar:round -->").length - 1, 1, "Radar's read is appended once and replaced on each read, not stacked");
    // The same through radar pr round, on a PR that has no ticket yet.
    sim.pr(114, { checks: [{ name: "lint", state: "pending", url: null }] });
    sim.sync();
    const r = sim.round(114, "Rebase onto main; nothing else.");
    sim.advance("4m");
    sim.pr(114, { mergeable: "CONFLICTING", mergeState: "DIRTY", updatedAt: "2026-11-28T05:20:00Z" });
    sim.sync();
    assert.ok(sim.get(r.id).brief.startsWith("Rebase onto main; nothing else."));
  },
} satisfies Incident;
