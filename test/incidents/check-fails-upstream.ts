import assert from "node:assert/strict";
import { getPr, prStatus } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const protocols = (state: "fail" | "pass") => ({ name: "OQ protocols", state, url: null });
const waiting = (sim: Parameters<Incident["run"]>[0], n: number) => prStatus(getPr(sim.db, `acme/app#${n}`) as never)?.waiting ?? "";

export default {
  id: "check-fails-upstream",
  incident:
    "In one week 61 step-backs fired on a check still failing after two rounds; several were checks that failed on the " +
    "base branch too, so no round could fix them. Each PR ran its rounds, stepped back, and froze until someone decided.",
  start: { start: "2026-12-18T09:00:00Z" },
  async run(sim) {
    // A merge left the base red on the check.
    sim.pr(500, { checks: [protocols("fail")], changedFiles: 2 });
    sim.sync();
    sim.work(sim.prTicket(500) as string);
    sim.gh.builds.set("acme/app#500", { sha: "m500abcdef12", checks: [protocols("fail")] });
    sim.pr(500, { state: "MERGED", updatedAt: "2026-12-18T09:10:00Z" });
    sim.sync();
    assert.match(getPr(sim.db, "acme/app#500")?.base_build ?? "", /"red"/);
    const queued = sim.count("pr_round_queued");

    // A PR opened later fails the same check: no round, no step-back, and it says what it waits on.
    sim.advance("10m");
    sim.pr(501, { checks: [protocols("fail")], changedFiles: 3 });
    sim.sync();
    assert.equal(sim.count("pr_round_queued"), queued, "no round on a check that fails on the base");
    assert.match(waiting(sim, 501), /OQ protocols, which fails on main too \(the build of m500abcdef.*waiting on a fix there/);
    for (let i = 0; i < 3; i++) {
      sim.advance("20m");
      sim.pr(501, { checks: [protocols("fail")], changedFiles: 3, updatedAt: `2026-12-18T1${i}:00:00Z` });
      sim.sync();
    }
    assert.equal(sim.stepBacks().length, 0, "nothing to step back from");

    // The base is fixed: a later merge's build is green, and the PR's failing check is work again.
    sim.pr(502, { changedFiles: 1 });
    sim.sync();
    sim.gh.builds.set("acme/app#502", { sha: "m502abcdef12", checks: [protocols("pass")] });
    sim.pr(502, { state: "MERGED", updatedAt: "2026-12-18T13:00:00Z" });
    sim.sync();
    sim.advance("10m");
    sim.pr(501, { checks: [protocols("fail")], changedFiles: 3, updatedAt: "2026-12-18T13:10:00Z" });
    sim.sync();
    assert.equal(sim.count("pr_round_queued"), queued + 1, "a round, now one can fix it");

    // A check failing on three other open PRs into the same base counts as upstream too.
    const flaky = { name: "e2e", state: "fail" as const, url: null };
    for (const n of [510, 511, 512]) sim.pr(n, { checks: [flaky], changedFiles: 1, headRef: `radar/pr-${n}` });
    sim.sync();
    const rounds = sim.count("pr_round_queued");
    sim.pr(513, { checks: [flaky], changedFiles: 1, headRef: "radar/pr-513" });
    sim.sync();
    assert.match(waiting(sim, 513), /e2e, which fails on 3 other open PRs into main too/);
    assert.equal(sim.count("pr_round_queued"), rounds, "no round for #513");
  },
} satisfies Incident;
