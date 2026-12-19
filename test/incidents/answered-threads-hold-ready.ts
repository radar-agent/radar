import assert from "node:assert/strict";
import type { Thread } from "../../src/forge/forge.ts";
import { getPr, type PrRow, prStage, prStatus } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const thread = (id: string, answeredAt: string): Thread => ({
  id,
  path: "src/orders.ts",
  line: 12,
  isResolved: false,
  isOutdated: false,
  comments: [
    { id: `${id}-1`, author: "dana", body: "This loop reads every order twice.", url: "", at: "2026-12-16T09:00:00Z", trusted: true },
    { id: `${id}-2`, author: "me", body: "Fixed in 4f2a91c: one pass now, with a test.", url: "", at: answeredAt, trusted: true },
  ],
});
const approval = (at: string) => ({ id: `R-${at}`, author: "dana", state: "APPROVED", body: "", at, commit: null, trusted: true });

export default {
  id: "answered-threads-hold-ready",
  incident:
    "2026-12-17: four approved PRs the git host would merge never showed as ready. Each had review threads its rounds had " +
    "answered and fixed, and the reviewer had approved after the answers, but nobody had resolved the threads, and Radar " +
    "counted every unresolved thread as feedback.",
  start: { start: "2026-12-17T10:00:00Z" },
  async run(sim) {
    // Answered at 10:00, approved at 11:00: signed off.
    sim.pr(310, {
      reviewDecision: "APPROVED",
      threads: [thread("T1", "2026-12-16T10:00:00Z")],
      reviews: [approval("2026-12-16T11:00:00Z")],
    });
    // Approved first, answered after: the reviewer hasn't seen the answer.
    sim.pr(311, {
      reviewDecision: "APPROVED",
      threads: [thread("T2", "2026-12-16T12:00:00Z")],
      reviews: [approval("2026-12-16T11:00:00Z")],
    });
    sim.sync();
    const row = (n: number) => getPr(sim.db, `acme/app#${n}`) as PrRow;
    const read = (n: number) => prStatus(row(n))?.snap as NonNullable<ReturnType<typeof prStatus>>["snap"];

    assert.equal(prStage(read(310)), "ready", "approved after the answer: the thread no longer holds it in feedback");
    assert.equal(prStatus(row(310))?.waiting, "approved and green: ready for you to merge");
    assert.equal(prStage(read(311)), "feedback", "approved before the answer: still the reviewer's to look at");
    assert.equal(sim.gh.calls.resolve, 1, "the signed-off thread is resolved, so a rule requiring resolved threads lets it merge");
    assert.equal(sim.count("pr_resolved"), 1);

    // Read again before the forge shows it resolved: resolved once.
    sim.pr(310, {
      reviewDecision: "APPROVED",
      threads: [thread("T1", "2026-12-16T10:00:00Z")],
      reviews: [approval("2026-12-16T11:00:00Z")],
      updatedAt: "2026-12-17T10:05:00Z",
    });
    sim.sync();
    assert.equal(sim.gh.calls.resolve, 1, "once per thread");
  },
} satisfies Incident;
