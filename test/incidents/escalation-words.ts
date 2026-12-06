import assert from "node:assert/strict";
import { listAsks } from "../../src/inbox/asks.ts";
import type { Incident } from "../sim.ts";

const failing = (updatedAt: string) => ({ checks: [{ name: "e2e", state: "fail" as const, url: null }], updatedAt });

export default {
  id: "escalation-words",
  incident:
    "A finding that survived two rounds went to the person; they answered in their own words ('close it, it's on main'), " +
    "which read as 'try once more': the finding's rounds were reset and another round was queued.",
  start: { start: "2026-12-05T12:00:00Z" },
  async run(sim) {
    sim.pr(160, failing("2026-12-05T12:00:00Z"));
    sim.sync();
    const t = sim.prTicket(160) as string;
    sim.work(t);
    sim.advance("10m");
    sim.pr(160, failing("2026-12-05T12:10:00Z"));
    sim.sync();
    sim.work(t);
    sim.advance("10m");
    sim.pr(160, failing("2026-12-05T12:20:00Z"));
    assert.equal(sim.sync().escalated.length, 1, "two rounds didn't clear it: the person decides");
    const esc = () => listAsks(sim.db, { status: "open" }).find((a) => a.context.some((r) => r.startsWith("pr-escalation:acme/app#160")));
    const ask = esc();
    assert.ok(ask);

    sim.answer(ask.id, "close it, it's already on main");
    sim.advance("10m");
    sim.pr(160, failing("2026-12-05T12:30:00Z"));
    assert.deepEqual(sim.sync().queued, [], "words are for the lead to act on, not another round");
    assert.notEqual(sim.get(t).status, "todo");
    assert.equal(sim.count("pr_round_queued"), 2);
    assert.match(sim.get(t).handoff, /already on main/, "the answer is on the ticket for the lead");
  },
} satisfies Incident;
