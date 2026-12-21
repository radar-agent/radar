import assert from "node:assert/strict";
import { listAsks } from "../../src/inbox/asks.ts";
import { getPr, prStatus, setShepherdOn } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const lint = { name: "lint", state: "fail" as const, url: null };
const thread = {
  id: "T_9",
  path: "src/api.ts",
  line: 40,
  isResolved: false,
  isOutdated: false,
  comments: [
    {
      id: "C_9",
      author: "reviewer",
      body: "Name this for what it returns.",
      url: "https://github.com/acme/app/pull/191#c9",
      at: "2026-12-06T09:00:00Z",
    },
  ],
};

export default {
  id: "shepherd-triggers",
  incident:
    "Checks on a repo were known-flaky and the person fixed them by hand, but every red run on a shepherded PR started " +
    "a round, then a step-back, then an ask: rounds had no way to leave a kind of finding to the person.",
  start: { start: "2026-12-06T09:00:00Z" },
  async run(sim) {
    // Rounds start on reviews and conflicts only. A PR with only a failing check: shown, nothing spent, however often.
    sim.c.cfg.prShepherdOn = ["reviews", "conflicts"];
    const only = "acme/app#190";
    for (const [i, sha] of ["aaa111", "bbb222", "ccc333", "ddd444"].entries()) {
      sim.pr(190, { checks: [lint], changedFiles: 2, headSha: sha, updatedAt: `2026-12-06T09:0${i}:00Z` });
      assert.deepEqual(sim.sync().queued, [], "no round on a kind rounds don't start on");
      sim.advance("10m");
    }
    const st = prStatus(getPr(sim.db, only) as NonNullable<ReturnType<typeof getPr>>);
    assert.deepEqual(st?.items, [], "nothing for a round");
    assert.deepEqual(
      st?.unworked?.map((i) => i.kind),
      ["check"],
      "the failing check is shown",
    );
    assert.match(st?.waiting ?? "", /left to you: rounds here don't start on checks/);
    assert.equal(sim.prTicket(190), null, "no ticket filed");
    assert.equal(sim.stepBacks().length, 0, "no step-back");
    assert.equal(sim.count("pr_escalated"), 0, "no ask");

    // A PR of its own: rounds on reviews alone. Its round's brief lists only the thread.
    sim.c.cfg.prShepherdOn = ["reviews", "checks", "conflicts"];
    const own = "acme/app#191";
    sim.pr(191, { checks: [lint], threads: [thread], changedFiles: 3, mergeable: "CONFLICTING", mergeState: "DIRTY" });
    sim.sync();
    setShepherdOn(sim.db, "human:sim", ["reviews"], { keys: [own] });
    const queued = sim.prTicket(191) as string;
    sim.advance("1m");
    sim.sync();
    const brief = sim.get(queued).brief;
    assert.match(brief, /thread:T_9/);
    assert.doesNotMatch(brief, /check:lint|conflict:/, "checks and conflicts aren't this PR's rounds'");
    sim.work(queued);
    // Its thread answered; the conflict and the check stay, and start nothing.
    sim.advance("10m");
    sim.pr(191, {
      checks: [lint],
      changedFiles: 3,
      headSha: "eee555",
      updatedAt: "2026-12-06T10:00:00Z",
      mergeable: "CONFLICTING",
      mergeState: "DIRTY",
    });
    assert.deepEqual(sim.sync().queued, []);
    assert.ok(!sim.queued(queued) && !sim.get(queued).claimed_by, "no round: its run only follows the PR");
    // Back to the setting: the check and the conflict are a round's again.
    setShepherdOn(sim.db, "human:sim", null, { keys: [own] });
    assert.deepEqual(sim.sync().queued, [own]);
    assert.match(sim.get(queued).brief, /check:lint:eee555/);
    assert.match(sim.get(queued).brief, /conflict:eee555/);
    assert.equal(listAsks(sim.db).length, 0);
  },
} satisfies Incident;
