import assert from "node:assert/strict";
import { listAsks } from "../../src/inbox/asks.ts";
import { getPr, type PrRow, prStatus } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const lint = (state: "fail" | "pass") => ({ name: "lint", state, url: null });

export default {
  id: "empty-pr-rounds",
  incident:
    "A PR whose fix was already on the base (rebased, its branch had nothing left beyond main) kept getting rounds for its " +
    "failing check: three rounds, a step-back, and the same 'close it?' ask twice.",
  start: { start: "2026-12-05T11:00:00Z" },
  async run(sim) {
    sim.pr(150, { checks: [lint("fail")], changedFiles: 3 });
    assert.deepEqual(sim.sync().queued, ["acme/app#150"], "a PR with changes and a failing check gets a round");
    const t = sim.prTicket(150) as string;
    sim.work(t);

    // The round rebased onto main, which already had the fix: the branch is now the base, and the check still fails.
    sim.advance("10m");
    sim.pr(150, { checks: [lint("fail")], changedFiles: 0, headSha: "ccc333", updatedAt: "2026-12-05T11:10:00Z" });
    assert.deepEqual(sim.sync().queued, [], "nothing beyond the base: no round");
    const asked = () => listAsks(sim.db).filter((a) => a.context.some((r) => r.startsWith("pr-close:acme/app#150")));
    assert.equal(asked().length, 1, "one ask to close it");
    assert.equal(asked()[0]?.ticket, t);

    for (const m of ["11:20", "11:30", "11:40"]) {
      sim.advance("10m");
      sim.pr(150, { checks: [lint("fail")], changedFiles: 0, headSha: "ccc333", updatedAt: `2026-12-05T${m}:00Z` });
      assert.deepEqual(sim.sync().queued, [], "still no round");
    }
    assert.equal(asked().length, 1, "and still the one ask");
    assert.equal(sim.count("pr_round_queued"), 1);
    assert.equal(sim.stepBacks().length, 0, "nothing to step back from");
    assert.match(prStatus(getPr(sim.db, "acme/app#150") as PrRow)?.waiting ?? "", /nothing beyond/, "the PR says why it waits");
  },
} satisfies Incident;
