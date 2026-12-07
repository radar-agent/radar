import assert from "node:assert/strict";
import { leadEvents } from "../../src/lead/wake.ts";
import { getPr } from "../../src/prs/prs.ts";
import { createTicket } from "../../src/tasks/tickets.ts";
import type { Incident } from "../sim.ts";

const lint = { name: "lint", state: "fail" as const, url: null };

export default {
  id: "merged-before-start",
  incident:
    "A PR was merged by the person a few seconds after the follower queued a round on it, and before the next read: " +
    "the conductor started a worker on the merged PR, and then one on the work stacked on its branch.",
  start: { start: "2026-12-06T08:00:00Z" },
  async run(sim) {
    const key = "acme/app#180";
    sim.pr(180, { checks: [lint], changedFiles: 3 });
    assert.deepEqual(sim.sync().queued, [key]);
    const round = sim.prTicket(180) as string;
    const stacked = createTicket(sim.db, "agent:lead", { title: "Build the export on the new API", repo: "clone", base: "radar/rd-180" });

    // Merged on GitHub; Radar's last read still has it open.
    sim.pr(180, { state: "MERGED", checks: [lint], changedFiles: 3, updatedAt: "2026-12-06T08:00:30Z" });
    assert.deepEqual(await sim.tick(), [], "no worker starts");
    assert.deepEqual(sim.running(), []);
    assert.equal(sim.gh.calls.state, 1, "one read of the PR's state; the next ticket knows from the database");
    assert.equal(getPr(sim.db, key)?.state, "MERGED");
    for (const id of [round, stacked.id]) {
      const t = sim.get(id);
      assert.equal(t.status, "backlog", `${id} goes to the backlog`);
      assert.equal(t.assignee, "lead", `${id} is the lead's to decide`);
      assert.match(t.backlog_why ?? "", /acme\/app#180 was merged before/);
      assert.equal(t.attempts, 0, "no attempt spent");
    }
    assert.equal(sim.count("pr_gone_before_start"), 2);
    assert.equal(sim.count("pr_closed"), 1);
    const news = leadEvents(sim.db, 0).items.map((i) => i.text);
    assert.equal(news.filter((t) => t.includes(`didn't start: ${key} was merged first`)).length, 2);

    // The next read closes out the PR and leaves the lead's tickets where they are.
    sim.advance("1m");
    sim.sync();
    assert.equal(sim.get(round).status, "backlog");
    assert.equal(sim.get(stacked.id).status, "backlog");
    assert.deepEqual(await sim.tick(), []);
  },
} satisfies Incident;
