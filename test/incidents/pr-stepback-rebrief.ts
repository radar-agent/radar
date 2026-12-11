import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

const lint = { name: "lint", state: "fail" as const, url: null };

export default {
  id: "pr-stepback-rebrief",
  incident:
    "2026-12-08: the lead accepted a PR's step-back with a revised brief; the brief went onto the read-only step-back, " +
    "which went back to todo on the stepback role and could only propose again. Four rounds bounced or were cancelled.",
  start: { start: "2026-12-08T00:00:00Z" },
  async run(sim) {
    // Two rounds on a check that stays red, so the PR steps back.
    const stepBack = (n: number) => {
      sim.pr(n, { checks: [lint], changedFiles: 3 });
      sim.sync();
      const own = sim.prTicket(n) as string;
      for (const sha of ["bbb222", "ccc333"]) {
        sim.work(own);
        sim.advance("20m");
        sim.pr(n, { checks: [lint], changedFiles: 3, headSha: sha, updatedAt: new Date(sim.now()).toISOString() });
        sim.sync();
      }
      const back = sim.stepBacks().find((t) => t.labels.includes(`pr:acme/app#${n}`));
      assert.ok(back, `PR #${n} steps back`);
      sim.work(back.id, { propose: "The lint rule fights the generated file: exclude it instead of fixing it by hand." });
      assert.equal(sim.get(back.id).outcome, "propose");
      return { own, back: back.id };
    };

    const a = stepBack(170);
    const brief = "Exclude src/generated/ from lint in .eslintignore; change nothing else.";
    sim.accept(a.back, "the step-back is right", brief);
    assert.equal(sim.get(a.back).status, "done", "the read-only step-back closes");
    assert.equal(sim.get(a.back).stage, "stepback");
    assert.equal(sim.get(a.own).status, "todo", "the PR's own ticket runs the next round");
    assert.ok(sim.get(a.own).brief.startsWith(brief), "on the lead's revised brief");
    assert.match(
      sim.get(a.own).handoff,
      /## Step-back rd-\w+ decided[\s\S]*exclude it instead of fixing it by hand/,
      "with the step-back's page",
    );
    assert.equal(sim.count("pr_round_queued") >= 1, true);

    // Rejecting one closes it too: the follower's rounds resume, the step-back doesn't run again.
    const b = stepBack(171);
    const { rejectProposal } = await import("../../src/tasks/proposals.ts");
    rejectProposal(sim.db, "agent:lead", b.back, "keep fixing the check");
    assert.equal(sim.get(b.back).status, "cancelled", "a rejected step-back closes instead of running again");
  },
} satisfies Incident;
