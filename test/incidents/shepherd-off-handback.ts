import assert from "node:assert/strict";
import { setShepherd } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const lint = { name: "lint", state: "fail" as const, url: null };

export default {
  id: "shepherd-off-handback",
  incident:
    "A PR the person only wanted watched (shepherding off) had its ticket sit in review for days after its work was " +
    "handed back, as if Radar were still following it to merge.",
  start: { start: "2026-12-06T15:00:00Z" },
  async run(sim) {
    sim.c.cfg.prShepherd = "off";
    sim.pr(210, { checks: [lint], changedFiles: 2 });
    sim.sync();
    assert.equal(sim.prTicket(210), null, "not followed: no round");
    // The lead queues one round by hand; its hand-back closes the ticket.
    const t = sim.round(210, "Fix lint, then stop.").id;
    sim.work(t);
    assert.equal(sim.get(t).status, "done", "handed back with shepherding off: done");
    assert.match(sim.get(t).close_reason ?? "", /shepherding acme\/app#210 is off/);
    sim.advance("10m");
    sim.pr(210, { checks: [lint], changedFiles: 2, headSha: "bbb222", updatedAt: "2026-12-06T15:10:00Z" });
    assert.deepEqual(sim.sync().queued, [], "nothing follows it");

    // A shepherded PR switched off with its ticket handed back: done too. Switched on again, it's followed again.
    sim.c.cfg.prShepherd = "on";
    sim.pr(211, { checks: [lint], changedFiles: 2 });
    sim.sync();
    const own = sim.prTicket(211) as string;
    sim.work(own);
    assert.equal(sim.get(own).status, "in_progress", "handed back: its run follows the PR");
    assert.equal(sim.get(own).claimed_by, null);
    setShepherd(sim.db, "human:sim", false, { keys: ["acme/app#211"] });
    assert.equal(sim.get(own).status, "done");
    setShepherd(sim.db, "human:sim", true, { keys: ["acme/app#211"] });
    assert.deepEqual(sim.sync().queued, ["acme/app#211"]);
  },
} satisfies Incident;
