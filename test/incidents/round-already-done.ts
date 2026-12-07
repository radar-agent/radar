import assert from "node:assert/strict";
import { listAsks } from "../../src/inbox/asks.ts";
import { getPr } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const lint = { name: "lint", state: "fail" as const, url: null };

export default {
  id: "round-already-done",
  incident:
    "A PR's round found nothing left to do (already-done), but the follower queued the next round from the check " +
    "still failing on the same commit, and the next, each finding the same thing.",
  start: { start: "2026-12-05T14:00:00Z" },
  async run(sim) {
    const key = "acme/app#170";
    sim.pr(170, { checks: [lint], changedFiles: 2 });
    assert.deepEqual(sim.sync().queued, [key]);
    const t = sim.prTicket(170) as string;
    sim.work(t, { alreadyDone: "lint fails on main too: it's the base's flake, not this change; nothing here to fix." });
    assert.equal(sim.get(t).status, "review");

    // CI runs again on the same commit and still fails: the same finding, while the lead decides the worker's case.
    for (const m of ["14:10", "14:20"]) {
      sim.advance("10m");
      sim.pr(170, { checks: [lint], changedFiles: 2, updatedAt: `2026-12-05T${m}:00Z` });
      assert.deepEqual(sim.sync().queued, [], "no round on the same finding while the proposal waits");
    }
    assert.equal(sim.get(t).status, "review", "the round's case waits for the lead");
    assert.equal(getPr(sim.db, key)?.shepherd, 1, "shepherding stays on");
    assert.equal(
      listAsks(sim.db).filter((a) => a.context.some((r) => r.startsWith(`pr-close:${key}|`))).length,
      0,
      "not superseded: no ask",
    );
    assert.match(getPr(sim.db, key)?.status ?? "", /waiting on the lead's decision/);

    // The lead accepts it. The same finding on the same commit still starts nothing.
    sim.accept(t, "the flake is on main; filed separately");
    sim.advance("10m");
    sim.pr(170, { checks: [lint], changedFiles: 2, updatedAt: "2026-12-05T14:30:00Z" });
    assert.deepEqual(sim.sync().queued, [], "the finding a round found done isn't handed to another");
    assert.equal(sim.count("pr_round_queued"), 1, "one round, the one that ran");

    // A new commit is new work: lint failing on it is a new finding.
    sim.advance("10m");
    sim.pr(170, { checks: [lint], changedFiles: 2, headSha: "bbb222", updatedAt: "2026-12-05T14:40:00Z" });
    assert.deepEqual(sim.sync().queued, [key], "a new head's finding gets a round");
    assert.equal(sim.get(t).outcome, null, "the new round starts with no outcome");
  },
} satisfies Incident;
