import assert from "node:assert/strict";
import { inboxItems } from "../../src/inbox/inbox.ts";
import { setStatus } from "../../src/tasks/tickets.ts";
import type { Incident } from "../sim.ts";

// A ticket that was parked, unparked and then shelved to backlog doesn't read as "parked after failing".
export default {
  id: "shelved-reads-as-parked",
  incident:
    "2026-12-02: the person's inbox held 31 'parked after failing' tickets that the lead had requeued and later shelved to backlog; each still carried its 11-27 crash.",
  start: { start: "2026-11-27T15:58:00Z", maxWorkers: 1 },
  async run(sim) {
    const ctx = { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, actor: "human:sim" as const };
    const parked = (id: string) => inboxItems(ctx).some((i) => i.kind === "parked" && i.id === id);
    const t = sim.ticket("Orders: one action sheet");
    for (let i = 0; i < sim.c.cfg.maxAttempts; i++) {
      sim.work(t.id, { exit: 1, ms: 120_000 }); // failed runs that got going: quick deaths alone never park
      if (sim.get(t.id).status === "todo") sim.db.prepare("UPDATE tickets SET defer_until = NULL WHERE id = ?").run(t.id);
    }
    assert.equal(sim.get(t.id).status, "backlog");
    assert.ok(parked(t.id), "really parked: the person sees it");

    sim.advance("8h");
    setStatus(sim.db, "agent:lead", t.id, "todo");
    assert.equal(sim.get(t.id).last_error, null, "queued again: a fresh start, its old error left in the events");
    sim.advance("52h");
    setStatus(sim.db, "agent:lead", t.id, "backlog");
    assert.ok(!parked(t.id), "shelved is not parked after failing");
  },
} satisfies Incident;
