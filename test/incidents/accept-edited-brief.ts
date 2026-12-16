import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

export default {
  id: "accept-edited-brief",
  incident:
    "2026-12-16: two workers handed back `propose` (the brief's file list was wrong); the lead rewrote each brief with `radar ticket edit`, " +
    "then ran `radar proposal accept` without `--brief`, and both tickets closed as done instead of starting again on the new brief.",
  start: { start: "2026-12-16T19:00:00Z" },
  run(sim) {
    const proposes = (title: string) => {
      const t = sim.ticket(title);
      sim.start(t.id);
      sim.handBack(t.id, {
        outcome: "propose",
        handoff: "The brief's file list can't hold: the change also needs the model and its migration.",
      });
      assert.equal(sim.get(t.id).status, "review");
      return t.id;
    };

    // Re-briefed while the proposal waited, then accepted: it starts again on the brief it was revised to.
    const revised = proposes("Orders keep their owner");
    const brief = "Files:\n- src/orders/model.ts\n- src/orders/migrations/\n\nChange: …";
    sim.rebrief(revised, brief);
    sim.accept(revised, "the plan needs those files");
    const t = sim.get(revised);
    assert.equal(t.status, "todo", "back on the queue, not done");
    assert.equal(t.brief, brief);
    assert.equal(t.outcome, null, "no longer a proposal");
    const decided = sim.db
      .prepare("SELECT json_extract(payload, '$.rebriefed') AS r FROM events WHERE ticket = ? AND kind = 'proposal_decided'")
      .get(revised) as { r: number };
    assert.equal(decided.r, 1, "the decision records the revised brief");

    // Accepted with nothing revised, it closes as before: the proposal needs no more work here.
    const closes = proposes("Orders show their owner");
    sim.accept(closes, "split into other tickets");
    assert.equal(sim.get(closes).status, "done");

    // A brief changed before the hand-back isn't a revision of the proposal.
    const earlier = sim.ticket("Moves keep their owner");
    sim.start(earlier.id);
    sim.rebrief(earlier.id, "Files: src/moves.ts");
    sim.handBack(earlier.id, { outcome: "propose", handoff: "This is already covered by the orders ticket." });
    sim.accept(earlier.id, "covered elsewhere");
    assert.equal(sim.get(earlier.id).status, "done");
  },
} satisfies Incident;
