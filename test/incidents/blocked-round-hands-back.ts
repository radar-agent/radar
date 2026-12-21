import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

// A model's round that hands back to the queue (`radar done --status todo --outcome blocked`, so a rebase step runs
// next) hasn't done what the lead's brief asks: the brief waits for the next round a model runs, as after a failure.
export default {
  id: "blocked-round-hands-back",
  incident:
    "2026-12-17: the lead queued a round with its own brief; the model's round read it, found the PR conflicting with " +
    "its base and handed back blocked to the queue for a rebase step. The brief was marked used, so the round after the " +
    "rebase would have run without it: the lead had to write it again.",
  start: { start: "2026-12-17T07:50:00Z" },
  async run(sim) {
    sim.pr(150, { changedFiles: 4 });
    sim.sync();
    const scope = "The PRs this one conflicts with have merged: rebase onto the base and carry their schema changes into the split files.";
    sim.round(150, scope);
    const t = sim.prTicket(150) as string;
    sim.start(t);
    const r = sim.handBack(t, {
      handoff: "Conflicts with the base in the schema files: a rebase step should run first.",
      outcome: "blocked",
      to: "todo",
    });
    assert.notEqual(r.done, "refused", JSON.stringify(r));
    assert.ok(sim.queued(t), "back for a round");
    assert.equal(sim.count("pr_guidance_used"), 0, "a round sent back to the queue hasn't used the brief");

    // The next read briefs the next round: the lead's words still lead it, and a round that hands on uses them.
    sim.advance("5m");
    sim.pr(150, { changedFiles: 4, headSha: "c".repeat(40), updatedAt: "2026-12-17T08:05:00Z" });
    sim.sync();
    assert.ok(sim.get(t).brief.startsWith(scope), "the brief still waits for a model's round");
    sim.start(t);
    sim.end(t, { done: true });
    assert.equal(sim.count("pr_guidance_used"), 1);
  },
} satisfies Incident;
