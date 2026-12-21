import assert from "node:assert/strict";
import type { PrSnap } from "../../src/forge/forge.ts";
import type { Read } from "../../src/prs/findings.ts";
import { getPr, prStage, prStates, prStatus } from "../../src/prs/prs.ts";
import type { Incident, Sim } from "../sim.ts";

const KEY = "acme/app#412";
const lockfile = {
  name: "lockfile",
  state: "fail" as const,
  url: "https://github.com/acme/app/actions/runs/9001/job/77",
  summary: 'ERR_PNPM_OUTDATED_LOCKFILE Cannot install with "frozen-lockfile" because pnpm-lock.yaml is not up to date with package.json',
};
const approved = {
  reviewDecision: "APPROVED",
  reviews: [{ id: "R_1", author: "reviewer", state: "APPROVED", body: "", at: "2026-12-18T09:00:00Z", commit: "aaa111", trusted: true }],
  checks: [{ name: "test", state: "pass" as const, url: null }],
  changedFiles: 3,
} satisfies Partial<PrSnap>;

const status = (sim: Sim) => prStatus(getPr(sim.db, KEY) as NonNullable<ReturnType<typeof getPr>>);

export default {
  id: "merge-queue-removal",
  incident:
    "2026-12-18: an approved PR the merge queue kept removing (its merge group's lockfile job failed: the lockfile was out " +
    "of date) still showed as ready in Radar. The removal, and the merge group's failing job, were read nowhere: no round " +
    "started, and the person kept putting it back in the queue.",
  start: { start: "2026-12-18T09:00:00Z" },
  async run(sim) {
    // Approved, green on its head, and in the queue: nothing to do here.
    sim.pr(412, { ...approved, queued: true, updatedAt: "2026-12-18T09:00:00Z" });
    assert.deepEqual(sim.sync().queued, []);
    assert.equal(status(sim)?.waiting, "in the merge queue");

    // The queue runs the merge group, its lockfile job fails, and the queue takes the PR out.
    sim.advance("12m");
    sim.pr(412, {
      ...approved,
      queued: false,
      updatedAt: "2026-12-18T09:12:00Z",
      dequeued: { at: "2026-12-18T09:12:00Z", reason: "failed_checks", head: "aaa111", checks: [lockfile] },
    });
    assert.deepEqual(sim.sync().queued, [KEY], "the removal starts a round");
    const st = status(sim);
    assert.notEqual(prStage(st?.snap as Read), "ready", "a PR the queue removed isn't ready");
    assert.ok(!prStates(getPr(sim.db, KEY) as NonNullable<ReturnType<typeof getPr>>).includes("ready"));
    assert.deepEqual(
      st?.items.map((i) => i.kind),
      ["queue"],
      "the removal is the finding",
    );
    const t = sim.prTicket(412) as string;
    const brief = sim.get(t).brief;
    assert.match(brief, /merge queue removed it/);
    assert.match(brief, /lockfile/, "the brief names the merge group's failing job");
    assert.match(brief, /pnpm-lock\.yaml is not up to date/, "and what it said");
    assert.match(brief, /actions\/runs\/9001/, "and where to read it");

    // The round updates the lockfile and pushes: a new head, green, still approved. The removal is history now.
    sim.work(t);
    sim.advance("10m");
    sim.pr(412, {
      ...approved,
      headSha: "bbb222",
      queued: false,
      updatedAt: "2026-12-18T09:30:00Z",
      dequeued: { at: "2026-12-18T09:12:00Z", reason: "failed_checks", head: "aaa111", checks: [lockfile] },
    });
    assert.deepEqual(sim.sync().queued, [], "no second round on a removal the round already answered");
    assert.deepEqual(status(sim)?.items, []);
    assert.equal(prStage(status(sim)?.snap as Read), "ready", "fixed: ready for the queue again");

    // Back in the queue, the merge group passes, and it merges.
    sim.advance("5m");
    sim.pr(412, { ...approved, headSha: "bbb222", queued: true, updatedAt: "2026-12-18T09:35:00Z" });
    assert.deepEqual(sim.sync().queued, []);
    assert.equal(status(sim)?.waiting, "in the merge queue");
    sim.advance("15m");
    sim.pr(412, { ...approved, headSha: "bbb222", state: "MERGED", queued: false, updatedAt: "2026-12-18T09:50:00Z" });
    sim.sync();
    assert.equal(getPr(sim.db, KEY)?.state, "MERGED");
    assert.equal(sim.get(t).status, "done", "its ticket closes with the merge");
  },
} satisfies Incident;
