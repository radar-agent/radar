import assert from "node:assert/strict";
import { listAsks } from "../../src/inbox/asks.ts";
import { leadEvents } from "../../src/lead/wake.ts";
import { getPr } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const lint = { name: "lint", state: "fail" as const, url: null };

export default {
  id: "round-already-done",
  incident:
    "A PR's fix landed on main through another PR. Its round said so (already-done), but the follower queued the " +
    "next round from the check still failing on the PR, and the next, each finding the same thing.",
  start: { start: "2026-12-05T14:00:00Z" },
  async run(sim) {
    const key = "acme/app#170";
    sim.pr(170, { checks: [lint], changedFiles: 2 });
    assert.deepEqual(sim.sync().queued, [key]);
    const t = sim.prTicket(170) as string;
    sim.work(t, { alreadyDone: "The fix is on main already (#171 merged it); this PR has nothing left to add." });
    assert.equal(sim.get(t).status, "review");

    // CI runs again on the PR and still fails: the read changes, and the finding is still open.
    for (const m of ["14:10", "14:20", "14:30"]) {
      sim.advance("10m");
      sim.pr(170, { checks: [lint], changedFiles: 2, updatedAt: `2026-12-05T${m}:00Z` });
      assert.deepEqual(sim.sync().queued, [], "no next round");
    }
    assert.equal(sim.get(t).status, "review", "the round's case waits for the lead");
    assert.equal(sim.count("pr_round_queued"), 1, "one round, the one that ran");
    assert.equal(getPr(sim.db, key)?.shepherd, 0, "Radar stopped following it");
    const asks = listAsks(sim.db).filter((a) => a.context.some((r) => r.startsWith(`pr-close:${key}|`)));
    assert.equal(asks.length, 1, "one ask to close it");
    assert.equal(asks[0]?.for_whom, "person");
    assert.equal(sim.count("pr_nothing_left"), 1);
    assert.ok(leadEvents(sim.db, 0).items.some((i) => i.text.includes(`${key}'s round (${t}) found nothing left`)));
  },
} satisfies Incident;
