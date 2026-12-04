import assert from "node:assert/strict";
import { getPr } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const status = (sim: { db: Parameters<typeof getPr>[0] }, n: number) =>
  JSON.parse(getPr(sim.db, `acme/app#${n}`)?.status ?? "{}") as {
    items: { kind: string }[];
    settled: boolean;
    waiting: string;
    snap: { mergeable?: string; mergeState?: string };
  };

export default {
  id: "mergeability-dropped",
  incident:
    "2026-12-04: every open PR's stored read had no mergeability. The poll asks for it separately and puts it on the light " +
    "read, but the full read that's stored never had it: a PR in conflict queued no round, and a green one waited on " +
    "'GitHub working out mergeability' for ever and never settled.",
  start: { start: "2026-12-04T10:00:00Z" },
  async run(sim) {
    sim.pr(130, { mergeable: "CONFLICTING", mergeState: "DIRTY" });
    sim.pr(131, { mergeable: "MERGEABLE", mergeState: "CLEAN", reviewDecision: "APPROVED" });

    assert.deepEqual(sim.sync().queued, ["acme/app#130"], "the conflicting PR gets a round");
    const conflicting = status(sim, 130);
    assert.deepEqual(
      conflicting.items.map((i) => i.kind),
      ["conflict"],
      "its brief asks for the rebase",
    );
    assert.equal(conflicting.snap.mergeable, "CONFLICTING", "the stored read keeps what the poll learned");

    const green = status(sim, 131);
    assert.equal(green.snap.mergeState, "CLEAN");
    assert.equal(green.settled, true, "green, mergeable and approved: settled");
    assert.equal(green.waiting, "approved and green: ready for you to merge");
  },
} satisfies Incident;
