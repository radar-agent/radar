import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pendingGuidance } from "../../src/prs/guidance.ts";
import { setWorkflow } from "../../src/workflows/workflows.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const LEAD = "agent:lead";

// The brief a ticket was filed with is the work its PR holds, not guidance for the PR's rounds: a script's rebase of the
// PR leaves nothing waiting for a model.
export default {
  id: "build-brief-as-guidance",
  incident:
    "2026-12-23: the first round on a PR recorded the brief its ticket was built from as the lead's guidance; the script " +
    "that rebased it handed back, and Radar queued a model's round to use guidance nobody had written.",
  start: { start: "2026-12-23T09:00:00Z", prShepherdOn: ["reviews", "checks", "conflicts", "behind"] },
  async run(sim) {
    mkdirSync(sim.w.home.roles, { recursive: true });
    writeFileSync(
      join(sim.w.home.roles, "rebase.md"),
      "---\ndescription: rebase, for the tests\nscript: true\ntools: [bash, read]\n---\ngit fetch origin\n",
    );
    setWorkflow(
      sim.db,
      sim.w.home,
      LEAD,
      "rebase-first",
      { stages: { "pr-round": [{ role: "rebase", when: { state: ["behind"] } }] } },
      "rebase behind PRs with the script",
    );
    // The ticket that built the change, and the PR opened from its branch, now behind its base.
    const t = sim.ticket("Retry failed uploads", { branch: "radar/rd-450", status: "backlog" }).id;
    sim.rebrief(t, "Retry a failed upload three times, then say which file it was.");
    g(sim.w.clone, "branch", "radar/rd-450");
    sim.pr(450, { mergeState: "BEHIND", changedFiles: 3 });
    sim.sync();
    assert.equal(sim.prTicket(450), t, "the PR's rounds are its own ticket's");
    assert.ok(sim.queued(t));
    assert.deepEqual(pendingGuidance(sim.db, "acme/app#450"), [], "nobody wrote any guidance");
    assert.ok(sim.get(t).brief.startsWith("<!-- radar:round -->"), "Radar's read is the whole brief");

    assert.deepEqual(await sim.nextStart(), [t]);
    sim.end(t, { done: true });
    assert.ok(!sim.queued(t), "the script's rebase was all there was to do");

    // Guidance the lead does write for the first round still leads it.
    const u = sim.ticket("Retry failed deletes", { branch: "radar/rd-451", status: "backlog" }).id;
    sim.rebrief(u, "Retry a failed delete three times.");
    sim.pr(451, { changedFiles: 3 });
    sim.sync();
    sim.round(451, "Rename the flag to retryOnFailure too.");
    const brief = sim.get(sim.prTicket(451) as string).brief;
    assert.ok(brief.startsWith("Rename the flag to retryOnFailure too."));
    assert.ok(!brief.includes("Retry a failed delete three times."));
  },
} satisfies Incident;
