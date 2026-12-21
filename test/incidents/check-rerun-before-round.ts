import assert from "node:assert/strict";
import type { Check } from "../../src/forge/forge.ts";
import type { Incident } from "../sim.ts";

const install: Check = {
  name: "install",
  state: "fail",
  url: "https://github.com/acme/app/actions/runs/9/job/1",
  summary: "npm ERR! code E401 Unable to authenticate",
  infra: 'it failed at "Set up job", before any of the code ran',
};
const unit: Check = { name: "unit", state: "fail", url: "https://github.com/acme/app/actions/runs/9/job/2", summary: "1 failing" };

export default {
  id: "check-rerun-before-round",
  incident:
    "2026-12-20: CI failures that weren't the code's (a registry answering 401 to the install, shards cancelled by the " +
    "runner, a build cache error) each cost a worker round, and usually an ask, only to report that nothing in the change " +
    "caused them.",
  start: { start: "2026-12-20T10:00:00Z" },
  async run(sim) {
    // A check the git host says failed on its runner before the code ran: it runs again once, and no round starts.
    sim.pr(310, { checks: [install], changedFiles: 2, headSha: "aaa111" });
    sim.sync();
    assert.equal(sim.count("pr_round_queued"), 0, "no round on a runner's failure");
    assert.deepEqual(sim.gh.reran.length, 1, "it ran again");
    assert.equal(sim.count("pr_rerun"), 1);

    // It fails the same way again on the same commit: now it's worth a round.
    sim.advance("15m");
    sim.pr(310, { checks: [install], changedFiles: 2, headSha: "aaa111", updatedAt: "2026-12-20T10:15:00Z" });
    sim.sync();
    assert.equal(sim.gh.reran.length, 1, "once per commit");
    assert.equal(sim.count("pr_round_queued"), 1, "a second failure on the same commit is a round's");

    // A failure in the code's own steps isn't run again by default: it's a round at once.
    sim.pr(311, { checks: [unit], changedFiles: 1, headSha: "bbb222" });
    sim.sync();
    assert.equal(sim.gh.reran.length, 1);
    assert.equal(sim.count("pr_round_queued"), 2);
  },
} satisfies Incident;
