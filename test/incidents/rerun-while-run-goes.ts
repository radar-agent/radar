import assert from "node:assert/strict";
import type { Check } from "../../src/forge/forge.ts";
import type { Incident } from "../sim.ts";

const job = (n: number) => `https://github.com/acme/app/actions/runs/9/job/${n}`;
const install: Check = { name: "install", state: "fail", url: job(1), infra: 'it failed at "Set up job", before any of the code ran' };
const e2e = (state: Check["state"]): Check => ({ name: "e2e", state, url: job(2) });

// A failed job can run again only once the rest of its CI run has ended. Until then it waits: no round starts on it.
export default {
  id: "rerun-while-run-goes",
  incident:
    "2026-12-23: a job failed on its runner while the rest of the run was still going; GitHub refused to run it again yet, " +
    "and Radar spent a worker round on it instead of trying once the run had ended.",
  start: { start: "2026-12-23T14:00:00Z" },
  async run(sim) {
    const read = (checks: Check[], updatedAt: string) => {
      sim.pr(440, { checks, changedFiles: 2, headSha: "ccc333", updatedAt });
      sim.sync();
    };
    sim.gh.stillGoing.add("9");
    read([install, e2e("pending")], "2026-12-23T14:00:00Z");
    assert.equal(sim.count("pr_round_queued"), 0, "no round while it waits to run again");
    assert.equal(sim.count("pr_rerun"), 0);

    // The last job ends a moment before GitHub counts the run as over: nothing about the PR changes after this read.
    sim.advance("10m");
    read([install, e2e("pass")], "2026-12-23T14:10:00Z");
    assert.equal(sim.count("pr_round_queued"), 0);
    sim.gh.stillGoing.clear();
    sim.advance("1m");
    sim.sync();
    assert.deepEqual(sim.gh.reran, [["9"]], "it runs again once the run has ended, though the PR reads the same");
    assert.equal(sim.count("pr_round_queued"), 0);

    // It fails again on the same commit: now it's a round's.
    sim.advance("10m");
    read([install, e2e("pass")], "2026-12-23T14:25:00Z");
    assert.equal(sim.gh.reran.length, 1, "once per commit");
    assert.equal(sim.count("pr_round_queued"), 1);
  },
} satisfies Incident;
