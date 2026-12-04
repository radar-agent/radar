import assert from "node:assert/strict";
import { listAsks } from "../../src/inbox/asks.ts";
import { inboxItems } from "../../src/inbox/inbox.ts";
import { leadEvents } from "../../src/lead/wake.ts";
import type { Incident } from "../sim.ts";

// Titles, questions, answers and times invented. A worker asked two questions about how two checklist items should be
// checked, which handed the ticket back to review to wait. The person answered both within a few hours. An answer
// changed nothing but the handoff: queueing the ticket again was left to the lead, which missed the event in a busy
// afternoon, and the inbox listed the ticket as the person's to review once no ask was open. It sat for hours more,
// until the lead requeued it.
export default {
  id: "answered-ask-waits",
  incident:
    "2026-12-02: a worker asked two questions and waited in review; both were answered, and nothing ran it for hours, until the lead noticed.",
  start: { start: "2026-12-02T10:15:00Z", maxWorkers: 1 },
  async run(sim) {
    const ctx = { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, actor: "human:sim" as const };
    const t = sim.ticket("Browser tests for the release checklist");
    assert.deepEqual(await sim.tick(), [t.id]);
    sim.advance("72m");

    // The worker asks about item 1: that hands the ticket back, to wait on the answer. Then it asks about
    // item 2 as well, after the hand-back (the same run, still alive for a moment).
    const first = sim.ask(t.id, "Item 1 (the settings page loads): should the test sign in first?");
    assert.equal(sim.get(t.id).status, "review");
    const second = sim.ask(t.id, "Item 2 (the reminder email): is a screenshot of the preview enough?");
    assert.equal(listAsks(sim.db, { ticket: t.id, status: "open" }).length, 2);
    assert.ok(!inboxItems(ctx).some((i) => i.kind === "review" && i.id === t.id), "waiting on answers isn't a review");

    // Both go to the lead first. Here it's busy and handles neither, so after askLeadMs (20 min) the conductor
    // passes them on to the person, without anyone remembering to.
    assert.ok(!inboxItems(ctx).some((i) => i.kind === "ask"), "the lead's first");
    await sim.run("21m");
    assert.deepEqual(
      inboxItems(ctx)
        .filter((i) => i.kind === "ask")
        .map((i) => i.id)
        .sort(),
      [first.id, second.id].sort(),
      "then the person's",
    );
    assert.ok(
      leadEvents(sim.db, 0).items.some((i) => i.text.includes(first.id) && /went to the person's inbox/.test(i.text)),
      "and the lead hears it",
    );

    // The first answer: the other question is still open, so it keeps waiting.
    sim.answer(first.id, "Yes, sign in as the demo user, then open the settings page and check the heading");
    assert.equal(sim.get(t.id).status, "review", "one ask is still open");
    assert.deepEqual(await sim.tick(), []);

    // The last answer, which says to skip that item: the ticket goes back on the queue with both answers, at once.
    sim.advance("90m");
    sim.answer(second.id, "Leave that item out for now; it waits for the email rework.");
    const after = sim.get(t.id);
    assert.equal(after.status, "todo", "the last answer puts it back on the queue");
    assert.match(after.handoff ?? "", /Item 1[\s\S]*demo user[\s\S]*email rework/, "with both answers in its handoff");
    assert.deepEqual(await sim.tick(), [t.id], "and the next tick runs it");
    assert.ok(!inboxItems(ctx).some((i) => i.id === t.id), "it was never the person's to review");
    assert.ok(
      leadEvents(sim.db, 0).items.some((i) => i.text.includes(t.id) && /back on the queue/.test(i.text)),
      "the lead hears it's running, with nothing to do",
    );
  },
} satisfies Incident;
