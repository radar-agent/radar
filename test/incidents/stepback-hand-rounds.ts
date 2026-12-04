import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

export default {
  id: "stepback-hand-rounds",
  incident:
    "2026-12-01: on app#101 the lead queued three narrow rounds by hand (radar pr round: rounds 4, 5 and 6, each its own CI check), " +
    'and the follower read them as "3 rounds without converging" and filed a step-back. The lead cancelled it; ' +
    "the next read filed another for the same rounds seconds later.",
  start: { start: "2026-12-01T12:00:00Z" },
  async run(sim) {
    const failing = (sha: string, check: string, at: string) =>
      sim.pr(101, { headSha: sha, updatedAt: at, checks: [{ name: check, state: "fail", url: null }] });
    failing("s1", "playwright / catalog flows 2/3", "2026-12-01T12:00:00Z");
    sim.sync();
    const t = sim.prTicket(101) as string;
    sim.work(t); // the follower's own round: it counts

    // Three rounds the lead queued by hand, each scoped to one check, each check a different one.
    const scoped = ["Behaviour changes section", "playwright / Playwright shard 1/4", "E2E Passed"];
    for (const [i, check] of scoped.entries()) {
      sim.round(101, `Only ${check}: nothing else on the PR.`);
      sim.work(t);
      sim.advance("20m");
      failing(`h${i}`, check, `2026-12-01T1${2 + i}:30:00Z`);
      sim.sync();
    }
    assert.equal(sim.stepBacks().length, 0, "rounds queued by hand are the lead's call, not the follower failing to converge");

    // The follower's own rounds still count: three of them without converging step back.
    for (const [i, check] of ["lint", "typecheck"].entries()) {
      sim.work(t);
      sim.advance("20m");
      failing(`f${i}`, check, `2026-12-01T16:0${i}:00Z`);
      sim.sync();
    }
    const [back] = sim.stepBacks();
    assert.ok(back, "three of the follower's rounds without converging: step back");

    // The lead cancels it: the same reading files no other.
    sim.cancel(back.id);
    for (let i = 0; i < 3; i++) {
      sim.advance("1m");
      failing("f1", "typecheck", `2026-12-01T16:1${i}:00Z`);
      sim.sync();
    }
    assert.equal(sim.stepBacks().filter((s) => s.status !== "cancelled").length, 0, "cancelled: no fresh step-back until rounds run again");
  },
} satisfies Incident;
