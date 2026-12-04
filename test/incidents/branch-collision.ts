import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

export default {
  id: "branch-collision",
  incident: "2026-11-27: a PR's shepherd round was runnable while another ticket worked the same branch.",
  start: { start: "2026-11-28T04:00:00Z" },
  async run(sim) {
    const head = "radar/rd-4r5kao";
    const other = sim.ticket("Library-scoped credential", { branch: head });
    sim.start(other.id);
    sim.pr(104, { headRef: head, checks: [{ name: "test", state: "fail", url: null }] });
    sim.sync();
    const shepherd = sim.prTicket(104);
    assert.ok(!shepherd || sim.get(shepherd).status !== "todo", "no round queued while another ticket works the branch");
    sim.end(other.id, { done: true });
    sim.advance("2m");
    sim.pr(104, {
      headRef: head,
      headSha: "bbb222",
      updatedAt: "2026-11-28T04:02:00Z",
      checks: [{ name: "test", state: "fail", url: null }],
    });
    sim.sync();
    assert.equal(sim.get(sim.prTicket(104) as string).status, "todo", "once it hands back, the round queues");
  },
} satisfies Incident;
