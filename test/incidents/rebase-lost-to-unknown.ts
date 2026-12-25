import assert from "node:assert/strict";
import { listAsks } from "../../src/inbox/asks.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const conflict = { mergeable: "CONFLICTING" as const, mergeState: "DIRTY" as const, changedFiles: 2 };
const unknown = { mergeable: "UNKNOWN" as const, mergeState: "UNKNOWN" as const, changedFiles: 2 };
const clean = { mergeable: "MERGEABLE" as const, mergeState: "CLEAN" as const, changedFiles: 2 };

// GitHub forgets every open PR's mergeability after a push to the base. Until it's worked out again, nothing is known
// about a conflict: a rebase already queued stands, and so does a question about one.
export default {
  id: "rebase-lost-to-unknown",
  incident:
    "2026-12-23: a merge to the base left every open PR's mergeability UNKNOWN for a minute; rebases queued and not yet " +
    "started were read as having nothing left to do and went to the backlog, and the PRs stayed in conflict.",
  start: { start: "2026-12-23T10:00:00Z" },
  async run(sim) {
    for (const n of [410, 412]) g(sim.w.clone, "branch", `radar/rd-${n}`);
    sim.pr(410, conflict);
    sim.pr(412, conflict);
    sim.sync();
    const [a, c] = [410, 412].map((n) => sim.prTicket(n) as string) as [string, string];
    assert.ok(sim.queued(a) && sim.queued(c));
    const queued = sim.count("pr_round_queued");

    // Another PR merges.
    sim.advance("1m");
    for (const n of [410, 412]) sim.pr(n, unknown);
    sim.sync();
    assert.ok(sim.queued(a), "the rebase still waits for a worker");
    assert.match(sim.get(a).brief, /Merge conflict with main/, "and its brief still asks for it");

    // One read later it's known: one still conflicts, the other doesn't.
    sim.advance("1m");
    sim.pr(410, conflict);
    sim.pr(412, clean);
    sim.sync();
    assert.ok(sim.queued(a));
    assert.equal(sim.count("pr_round_queued"), queued, "the same round, never queued twice");
    assert.ok(!sim.queued(c), "known to merge: nothing left for a round");

    // A check fails too while it's unknown again: the round has both to do.
    sim.advance("1m");
    sim.pr(410, { ...unknown, checks: [{ name: "unit", state: "fail", url: null }] });
    sim.sync();
    assert.match(sim.get(a).brief, /Merge conflict with main[\s\S]*Check failing: unit|Check failing: unit[\s\S]*Merge conflict with main/);

    // Rounds that leave the conflict there put it to the lead; the question stands while GitHub works it out again.
    for (const hour of [11, 12]) {
      sim.pr(410, { ...conflict, updatedAt: `2026-12-23T${hour}:00:00Z` });
      sim.sync();
      assert.deepEqual(await sim.nextStart(), [a]);
      sim.end(a, { done: true });
      sim.advance("5m");
    }
    sim.pr(410, { ...conflict, updatedAt: "2026-12-23T13:00:00Z" });
    sim.sync();
    const about = () => listAsks(sim.db, { status: "open" }).filter((x) => x.context.some((r) => r.includes("acme/app#410|conflict:")));
    assert.equal(about().length, 1, "two rounds didn't clear it: the lead's");
    sim.advance("1m");
    sim.pr(410, unknown);
    sim.sync();
    assert.equal(about().length, 1, "not withdrawn as fixed");
  },
} satisfies Incident;
