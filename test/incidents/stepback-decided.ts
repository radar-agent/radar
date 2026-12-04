import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

export default {
  id: "stepback-decided",
  incident: "2026-11-27: after the lead accepted step-back proposals, the next reads filed fresh step-backs within minutes, three of them.",
  start: { start: "2026-11-28T02:00:00Z" },
  async run(sim) {
    const failing = (sha: string, at: string) =>
      sim.pr(105, { headSha: sha, updatedAt: at, checks: [{ name: "e2e", state: "fail", url: null }] });
    failing("s1", "2026-11-28T02:00:00Z");
    sim.sync();
    const t = sim.prTicket(105) as string;
    sim.work(t);
    failing("s2", "2026-11-28T02:20:00Z");
    sim.advance("20m");
    sim.sync();
    sim.work(t);
    failing("s3", "2026-11-28T02:40:00Z");
    sim.advance("20m");
    sim.sync();
    const [back] = sim.stepBacks();
    assert.ok(back, "e2e failed after two rounds on it: step back");
    sim.work(back.id, { propose: "The e2e env is broken on master too; fix it there first, then rerun." });
    sim.accept(back.id);
    for (let i = 0; i < 4; i++) {
      sim.advance("5m");
      failing("s3", `2026-11-28T03:0${i}:00Z`);
      sim.sync();
    }
    assert.equal(sim.stepBacks().length, 1, "decided: no fresh step-back until rounds run again");
  },
} satisfies Incident;
