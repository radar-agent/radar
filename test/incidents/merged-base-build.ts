import assert from "node:assert/strict";
import { leadEvents } from "../../src/lead/wake.ts";
import { getPr } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const lint = { name: "lint", state: "fail" as const, url: null };
const pending = { name: "build", state: "pending" as const, url: null };

export default {
  id: "merged-base-build",
  incident:
    "A shepherded PR merged and its ticket closed at once, while the build of the merge commit on main went red: " +
    "nobody heard, and main stayed broken until the next PR's checks failed on it.",
  start: { start: "2026-12-06T12:00:00Z" },
  async run(sim) {
    // Two PRs, each with a round that ran.
    for (const n of [200, 201]) {
      sim.pr(n, { checks: [lint], changedFiles: 2 });
      sim.sync();
      sim.work(sim.prTicket(n) as string);
      sim.advance("5m");
    }
    const red = sim.prTicket(200) as string;
    const green = sim.prTicket(201) as string;

    // Both merge. The build of each merge commit is still running: the tickets wait, in the backlog.
    sim.gh.builds.set("acme/app#200", { sha: "m200abcdef12", checks: [pending] });
    sim.gh.builds.set("acme/app#201", { sha: "m201abcdef12", checks: [] });
    sim.pr(200, { state: "MERGED", updatedAt: "2026-12-06T12:20:00Z" });
    sim.pr(201, { state: "MERGED", updatedAt: "2026-12-06T12:20:00Z" });
    sim.sync();
    for (const t of [red, green]) assert.equal(sim.get(t).status, "backlog", `${t} waits on the base build`);
    assert.deepEqual(await sim.tick(), [], "nothing starts on a merged PR");
    assert.deepEqual(sim.violations(), [], "a ticket waiting on its base build isn't a leftover");

    // #200's build fails: its ticket goes to the lead, naming the check and the commit. No round.
    sim.advance("10m");
    sim.gh.builds.set("acme/app#200", { sha: "m200abcdef12", checks: [{ name: "build", state: "fail", url: null }] });
    sim.sync();
    const t = sim.get(red);
    assert.equal(t.status, "backlog");
    assert.equal(t.assignee, "lead");
    assert.match(t.backlog_why ?? "", /build of m200abcdef on main.*failed: build/);
    assert.equal(sim.count("pr_round_queued"), 2, "no round on a merged PR");
    assert.ok(
      leadEvents(sim.db, 0).items.some((i) => i.text.includes("acme/app#200 merged, and the build of m200abcdef on main failed (build)")),
    );

    // #201's build passes: done.
    sim.gh.builds.set("acme/app#201", { sha: "m201abcdef12", checks: [{ name: "build", state: "pass", url: null }] });
    sim.advance("10m");
    sim.sync();
    assert.equal(sim.get(green).status, "done");
    assert.match(getPr(sim.db, "acme/app#201")?.base_build ?? "", /"green"/);

    // A merged PR whose base build never reports: it stops waiting after a day.
    sim.pr(202, { checks: [lint], changedFiles: 2 });
    sim.sync();
    const quiet = sim.prTicket(202) as string;
    sim.work(quiet);
    sim.gh.builds.set("acme/app#202", { sha: "m202abcdef12", checks: [] });
    sim.pr(202, { state: "MERGED", updatedAt: "2026-12-06T13:00:00Z" });
    sim.sync();
    sim.advance("23h");
    sim.sync();
    assert.equal(sim.get(quiet).status, "backlog", "still waiting on its base build");
    sim.advance("2h");
    sim.sync();
    assert.equal(sim.get(quiet).status, "done");
    assert.match(sim.get(quiet).close_reason ?? "", /didn't pass or fail within 24h/);
  },
} satisfies Incident;
