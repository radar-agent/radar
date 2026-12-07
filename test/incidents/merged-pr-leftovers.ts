import assert from "node:assert/strict";
import { listAsks } from "../../src/inbox/asks.ts";
import { leadEvents } from "../../src/lead/wake.ts";
import { createTicket, relate } from "../../src/tasks/tickets.ts";
import type { Incident } from "../sim.ts";

const lint = { name: "lint", state: "fail" as const, url: null };
const thread = {
  id: "T_1",
  path: "src/app.ts",
  line: 12,
  isResolved: false,
  isOutdated: false,
  comments: [
    {
      id: "C_1",
      author: "reviewer",
      body: "This drops the error.",
      url: "https://github.com/acme/app/pull/160#c1",
      at: "2026-12-04T09:00:00Z",
    },
  ],
};

export default {
  id: "merged-pr-leftovers",
  incident:
    "A PR merged while a read of GitHub failed half-way: its row said MERGED, no pr_closed was ever recorded, and its " +
    "shepherd ticket, step-back and escalation ask stayed open for two days.",
  start: { start: "2026-12-04T09:00:00Z" },
  async run(sim) {
    const key = "acme/app#160";
    // Two rounds on a failing check and a review thread: the thread is escalated to the person, the check steps back.
    sim.pr(160, { checks: [lint], threads: [thread], changedFiles: 4 });
    sim.sync();
    const own = sim.prTicket(160) as string;
    sim.work(own);
    sim.advance("20m");
    sim.pr(160, { checks: [lint], threads: [thread], changedFiles: 4, headSha: "bbb222", updatedAt: "2026-12-04T09:20:00Z" });
    sim.sync();
    sim.work(own);
    sim.advance("20m");
    sim.pr(160, { checks: [lint], threads: [thread], changedFiles: 4, headSha: "ccc333", updatedAt: "2026-12-04T09:40:00Z" });
    sim.sync();
    const [back] = sim.stepBacks();
    assert.ok(back, "the check steps back");
    const escalation = listAsks(sim.db).find((a) => a.status === "open" && a.context.some((r) => r.startsWith(`pr-escalation:${key}|`)));
    assert.ok(escalation, "the thread went to the person");
    // The ticket that opened the PR, waiting in review on its branch, and a follow-up it turned up on the same branch.
    const opener = sim.ticket("Handle the error in app", { branch: "radar/rd-160" });
    sim.work(opener.id);
    const followUp = createTicket(sim.db, "agent:lead", { title: "Log the dropped error too", repo: "clone", discoveredFrom: opener.id });
    sim.db.prepare("UPDATE tickets SET branch = 'radar/rd-160' WHERE id = ?").run(followUp.id);
    relate(sim.db, "agent:lead", own, followUp.id, "related");

    // The person merges it. The next read sees it merged, but GitHub drops the full read of another PR that changed.
    sim.advance("1h");
    sim.pr(161, { checks: [lint], changedFiles: 2 });
    sim.pr(160, { state: "MERGED", headSha: "ccc333", updatedAt: "2026-12-04T10:40:00Z" });
    sim.gh.failDetails = 1;
    assert.throws(() => sim.sync(), /HTTP 502/);
    sim.advance("1m");
    sim.sync();

    assert.equal(sim.get(own).status, "done", "the PR's own ticket is done: its work merged");
    assert.equal(sim.get(opener.id).status, "done", "so is the ticket whose branch the PR was");
    assert.equal(sim.get(back.id).status, "cancelled", "its step-back has nothing left to decide");
    assert.match(sim.get(back.id).close_reason ?? "", /acme\/app#160 was merged/);
    assert.equal(listAsks(sim.db).find((a) => a.id === escalation.id)?.status, "withdrawn", "nor has the escalation");
    assert.equal(sim.get(followUp.id).status, "todo", "a follow-up stays");
    assert.equal(sim.count("pr_closed"), 1);
    const news = leadEvents(sim.db, 0).items.map((i) => i.text);
    assert.ok(
      news.some((t) => t.startsWith(`${key} was merged; Radar closed`)),
      "the lead hears what closed with it",
    );

    sim.advance("1m");
    sim.sync();
    assert.equal(sim.count("pr_closed"), 1, "announced once");
  },
} satisfies Incident;
