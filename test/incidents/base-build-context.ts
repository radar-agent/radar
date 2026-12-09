import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

const fail = (name: string) => ({ name, state: "fail" as const, url: null });
const pass = (name: string) => ({ name, state: "pass" as const, url: null });

export default {
  id: "base-build-context",
  incident:
    "2026-12-09: a merged PR's base build went red on a flaky suite. The lead spent about 15 calls (git log, the workflow " +
    "file, sqlite over PR status) to find what Radar already knew: the same check was red on two open PRs, and the next " +
    "base build was green.",
  start: { start: "2026-12-09T22:00:00Z" },
  async run(sim) {
    // Two open PRs, each red on the same suite (shepherding off, so nothing runs on them).
    for (const n of [301, 302]) sim.pr(n, { checks: [fail("e2e")], changedFiles: 2 });
    sim.sync();
    for (const n of [301, 302]) sim.db.prepare("UPDATE prs SET shepherd = 0 WHERE key = ?").run(`acme/app#${n}`);

    // #300 merges, and its base build fails on that suite.
    sim.pr(300, { checks: [pass("e2e")], changedFiles: 2 });
    sim.sync();
    sim.gh.builds.set("acme/app#300", { sha: "m300abcdef12", checks: [fail("e2e")] });
    sim.pr(300, { state: "MERGED", updatedAt: "2026-12-09T22:10:00Z" });
    sim.sync();
    sim.advance("5m");
    sim.sync();
    const ev = sim.db
      .prepare("SELECT ticket FROM events WHERE kind = 'pr_base_build' AND json_extract(payload, '$.result') = 'red'")
      .get() as { ticket: string } | undefined;
    assert.ok(ev?.ticket, "the red build goes to the lead as a ticket");
    const red = ev.ticket;
    const why = sim.get(red).backlog_why ?? "";
    assert.match(why, /failed: e2e/);
    assert.match(why, /the same check fails on 2 open PR\(s\): acme\/app#301, acme\/app#302/, "what Radar knows is in the ticket");

    // The next merge's base build is green: the lead's ticket says so.
    sim.pr(303, { checks: [pass("e2e")], changedFiles: 1 });
    sim.sync();
    sim.gh.builds.set("acme/app#303", { sha: "m303abcdef12", checks: [pass("e2e")] });
    sim.pr(303, { state: "MERGED", updatedAt: "2026-12-09T22:30:00Z" });
    sim.sync();
    sim.advance("5m");
    sim.sync();
    assert.match(sim.get(red).handoff, /Later: the build of m303abcdef on main \(acme\/app#303's merge\) is green\./);
  },
} satisfies Incident;
