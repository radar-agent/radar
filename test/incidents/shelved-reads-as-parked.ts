import assert from "node:assert/strict";
import { inboxItems } from "../../src/inbox/inbox.ts";
import { setStatus } from "../../src/tasks/tickets.ts";
import type { Incident } from "../sim.ts";

// Dozens of tickets: on 2026-11-27 each crashed three times ("agent exited with code 1") and parked. The lead queued
// them again that night (attempts back to 0), and days later shelved the whole queue to backlog. Unparking kept
// last_error, so every shelved ticket still read as "parked after failing", and the person's inbox filled with
// failures that weren't.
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
      sim.work(t.id, { exit: 1 });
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
