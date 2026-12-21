import assert from "node:assert/strict";
import { createStream } from "../../src/tasks/streams.ts";
import { createTicket } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const pass = { name: "test", state: "pass" as const, url: null };

// A stream whose open work all waits on the person (its PRs handed back for their review or merge) has nothing for
// Radar to start: it isn't starved. Work the lead could queue makes it starved again.
export default {
  id: "starved-waiting-on-person",
  incident:
    "2026-12-04: a stream's open work was PRs ready for the person's review; every half hour the lead heard it was starved, and it held the stream to stop the nags, which stopped those PRs' rounds too.",
  start: { start: "2026-12-04T13:00:00Z", poolSize: 4, maxWorkers: 3 },
  async run(sim) {
    const starved = () =>
      (
        sim.db
          .prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'stream_starved' AND json_extract(payload, '$.stream') = 'invariant'")
          .get() as { n: number }
      ).n;
    createStream(sim.db, "human:sim", 3, "invariant", {
      title: "Invariant",
      match: { repos: ["clone"] },
      reserve: 1,
      checkouts: { clone: 1 },
    });
    for (const n of [310, 311]) g(sim.w.clone, "branch", `radar/rd-${n}`);

    // Two PRs, each with a round that ran: their tickets wait in review, on the person.
    for (const n of [310, 311]) {
      sim.pr(n, { checks: [{ name: "test", state: "fail", url: null }], changedFiles: 2 });
      sim.sync();
      const t = sim.prTicket(n) as string;
      assert.deepEqual(await sim.nextStart(), [t]);
      sim.end(t, { done: true });
      sim.pr(n, { checks: [pass], changedFiles: 2, headSha: `fix${n}`, updatedAt: new Date(sim.now()).toISOString() });
      sim.sync();
      assert.equal(sim.get(t).status, "in_progress", "its run follows the PR, for the person to merge");
      assert.ok(!sim.get(t).claimed_by && !sim.queued(t), "no worker on it, and none wanted");
    }

    // Hours pass with the reserve idle: nothing for Radar to start, so no starved news.
    await sim.run("2h");
    assert.equal(starved(), 0, "a stream waiting on the person isn't starved");

    // Work the lead planned and parked: now there is something to queue, and the lead hears it.
    createTicket(sim.db, "agent:lead", { title: "Invariant: audit export", repo: "clone", status: "backlog", backlogWhy: "after the PRs" });
    await sim.run("30m");
    assert.ok(starved() >= 1, "planned work in backlog: starved again");
  },
} satisfies Incident;
