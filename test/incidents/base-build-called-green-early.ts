import assert from "node:assert/strict";
import { buildChecks } from "../../src/forge/github/github.ts";
import { getPr } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const KEY = "acme/app#310";
const at = "2026-12-28T08:00:00Z";
/** A job as GitHub's GraphQL gives it, and a workflow run on the commit. */
const job = (name: string, conclusion: string) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion, startedAt: at });
const run = (event: string, conclusion: string | null) => ({
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion,
  createdAt: at,
  workflowRun: { event, url: "https://github.com/acme/app/actions/runs/7", workflow: { name: "CI" } },
});
const queue = run("merge_group", "SUCCESS");

export default {
  id: "base-build-called-green-early",
  incident:
    "2026-12-28: a repo's builds of its base failed, and Radar recorded every merge as green. It read the build while " +
    "the quick jobs had passed and the slow ones hadn't started, or took the merge queue's passing run for the push's, which was " +
    "cancelled by the next merge. Nobody was told.",
  start: { start: at },
  async run(sim) {
    sim.pr(310, { checks: [{ name: "lint", state: "fail", url: null }], changedFiles: 2 });
    sim.sync();
    const own = sim.prTicket(310) as string;
    sim.work(own);
    const build = (jobs: ReturnType<typeof job>[], runs: ReturnType<typeof run>[]) => {
      sim.advance("10m");
      sim.gh.builds.set(KEY, { sha: "m310abcdef12", checks: buildChecks(jobs, runs) });
      sim.sync();
    };
    const result = () => getPr(sim.db, KEY)?.base_build ?? "";
    sim.pr(310, { state: "MERGED", updatedAt: "2026-12-28T08:05:00Z" });

    build([job("lint", "SUCCESS")], [queue, run("push", null)]);
    assert.doesNotMatch(result(), /"green"/, "jobs of the push's run are still to start");
    build([job("lint", "SUCCESS")], [queue, run("push", "CANCELLED")]);
    assert.doesNotMatch(result(), /"green"/, "a cancelled build says nothing, whatever the queue's run said");
    assert.notEqual(sim.get(own).status, "done", "its ticket still waits on the build");

    build([job("lint", "SUCCESS"), job("e2e", "FAILURE")], [queue, run("push", "FAILURE")]);
    assert.match(result(), /"red"/);
    assert.match(sim.get(own).backlog_why ?? "", /e2e/, "the lead hears which check failed");
  },
} satisfies Incident;
