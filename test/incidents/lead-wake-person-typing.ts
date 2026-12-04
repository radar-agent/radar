import assert from "node:assert/strict";
import { LeadWaker, leadCursor, leadEvents, leadNews } from "../../src/lead/wake.ts";
import { FakeLeadTab } from "../fakes.ts";
import type { Incident } from "../sim.ts";

const outcomes = (sim: Parameters<Incident["run"]>[0]) =>
  (sim.db.prepare("SELECT payload FROM events WHERE kind = 'lead_message' ORDER BY seq").all() as { payload: string }[]).map(
    (r) => (JSON.parse(r.payload) as { outcome: string }).outcome,
  );

// The person's own typing in the lead's tab is theirs: a wake waits while the box is changing, and never types into a
// box holding their unsent text, however still it sits. The news isn't lost: it isn't marked delivered, so the hooks
// hand it over when the person sends their message and the lead's turn ends.
export default {
  id: "lead-wake-person-typing",
  incident:
    "2026-12-04: the waker typed into the lead's tab without checking the box was settled, and marked news delivered whether or not it went in",
  start: { start: "2026-12-04T20:00:00Z", maxWorkers: 3 },
  async run(sim) {
    leadCursor(sim.db);
    const tab = new FakeLeadTab();
    tab.workOnSubmit = true;
    const waker = new LeadWaker({ db: sim.db, cfg: { leadWake: "watch", leadWakeEveryMs: 180_000 }, log: sim.c.log }, tab, {
      pause: async () => {},
    });
    const t = sim.ticket("Tighten the sidebar spacing");
    sim.work(t.id);
    sim.advance("40s");

    for (const s of ["Wh", "What's", "What's the plan"]) {
      tab.personTypes(s);
      assert.equal(await waker.tick(sim.now()), null, `typing (“${s}”): it waits`);
      sim.advance("3s");
    }
    assert.deepEqual(outcomes(sim), [], "waiting isn't recorded");
    for (let i = 0; i < 40; i++) {
      assert.equal(await waker.tick(sim.now()), null);
      sim.advance("15s");
    }
    assert.deepEqual(tab.typed, [], "ten minutes of a still draft: never typed into");
    assert.deepEqual(outcomes(sim), ["deferred"], "deferred, recorded once");
    assert.equal(leadEvents(sim.db, leadCursor(sim.db)).items.length, 1, "the news isn't marked delivered");

    // The person sends their own message; the lead's turn ends, and its stop hook hands over the news.
    await tab.keys("p-lead", ["enter"]);
    assert.deepEqual(tab.sent, ["What's the plan"]);
    tab.answer("Here's the plan.");
    const news = leadNews(sim.db, "turn-end");
    assert.match(news, new RegExp(`${t.id} “Tighten the sidebar spacing” is back for review`), "the turn's end delivers it");
    assert.equal(await waker.tick(sim.now()), null, "nothing left to wake it for");
    assert.deepEqual(tab.typed, []);
  },
} satisfies Incident;
