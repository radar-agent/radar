import assert from "node:assert/strict";
import { checksOf } from "../../src/forge/github/github.ts";
import { getPr } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const url = "https://github.com/acme/app/actions/runs/9100/job/1";
/** A check run as GitHub's GraphQL returns it for a job whose runner couldn't clone the repo. */
const checkoutFailed = {
  __typename: "CheckRun",
  name: "e2e",
  status: "COMPLETED",
  conclusion: "FAILURE",
  startedAt: "2026-12-18T09:10:00Z",
  detailsUrl: url,
  steps: {
    nodes: [
      { name: "Set up job", conclusion: "SUCCESS" },
      { name: "Run actions/checkout@v4", conclusion: "FAILURE" },
      { name: "Run tests", conclusion: "SKIPPED" },
    ],
  },
};

export default {
  id: "base-build-runner-checkout",
  incident:
    "A merged PR's base build failed at the runner's checkout (git exited 128 in actions/checkout, before any of the " +
    "code ran). Radar read it as red and filed a P1 ticket for the lead to fix the base, which nothing was wrong with: " +
    "a run again passed.",
  start: { start: "2026-12-18T09:00:00Z" },
  async run(sim) {
    // The adapter reads the failure as the runner's.
    const [e2e] = checksOf([checkoutFailed]);
    assert.equal(e2e?.state, "fail");
    assert.match(e2e?.infra ?? "", /actions\/checkout/);
    const [code] = checksOf([{ ...checkoutFailed, steps: { nodes: [{ name: "Run tests", conclusion: "FAILURE" }] } }]);
    assert.equal(code?.infra, undefined, "a failure in the code's own steps is the code's");

    sim.pr(300, { checks: [{ name: "e2e", state: "fail", url: null }], changedFiles: 2 });
    sim.sync();
    const own = sim.prTicket(300) as string;
    sim.work(own);
    sim.advance("5m");
    sim.gh.builds.set("acme/app#300", { sha: "m300abcdef12", checks: [{ name: "e2e", state: "pending", url }] });
    sim.pr(300, { state: "MERGED", updatedAt: "2026-12-18T09:05:00Z" });
    sim.sync();

    // The build fails at checkout: run again, not a ticket.
    sim.advance("10m");
    sim.gh.builds.set("acme/app#300", { sha: "m300abcdef12", checks: [e2e as never] });
    sim.sync();
    assert.deepEqual(sim.gh.reran, [["9100"]], "the failed job runs again");
    assert.equal(sim.count("pr_base_build_rerun"), 1);
    assert.equal(sim.get(own).status, "backlog", "still waiting on the build");
    assert.equal(sim.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE title LIKE 'Base build red%'").get()?.n, 0);

    // The run again passes: done, and nothing for the lead.
    sim.advance("10m");
    sim.gh.builds.set("acme/app#300", { sha: "m300abcdef12", checks: [{ name: "e2e", state: "pass", url }] });
    sim.sync();
    assert.equal(sim.get(own).status, "done");
    assert.match(getPr(sim.db, "acme/app#300")?.base_build ?? "", /"green"/);

    // Another merge fails at checkout twice: the second time is red, and says it was run again.
    sim.pr(301, { checks: [{ name: "e2e", state: "fail", url: null }], changedFiles: 2 });
    sim.sync();
    const next = sim.prTicket(301) as string;
    sim.work(next);
    sim.gh.builds.set("acme/app#301", { sha: "m301abcdef12", checks: [e2e as never] });
    sim.pr(301, { state: "MERGED", updatedAt: "2026-12-18T09:40:00Z" });
    sim.sync();
    assert.equal(sim.count("pr_base_build_rerun"), 2);
    sim.advance("10m");
    sim.sync();
    assert.equal(sim.count("pr_base_build_rerun"), 2, "once per commit");
    assert.equal(sim.get(next).status, "backlog");
    assert.match(sim.get(next).backlog_why ?? "", /failed on the runner first \(e2e\) and was run again once/);
  },
} satisfies Incident;
