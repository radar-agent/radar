import assert from "node:assert/strict";
import { hasDraft } from "../../src/lead/deliver.ts";
import { LeadWaker, leadCursor, leadEvents } from "../../src/lead/wake.ts";
import { FakeLeadTab } from "../fakes.ts";
import type { Incident } from "../sim.ts";

const deliveries = (sim: Parameters<Incident["run"]>[0]) =>
  (
    sim.db.prepare("SELECT actor, payload FROM events WHERE kind = 'lead_message' ORDER BY seq").all() as {
      actor: string;
      payload: string;
    }[]
  ).map((r) => ({ actor: r.actor, ...(JSON.parse(r.payload) as { outcome: string; via: string; text: string; retried?: boolean }) }));

// The shape of what happened (ids and words invented): short wakes (one update) reached the lead; every wake that
// carried a dozen updates was logged as sent and never reached its conversation. The burst was taken as a paste and its
// Enter lost; nothing checked the turn started, a line starting `[conductor]` didn't count as a draft, and the news was
// marked delivered. Now the wake is one short line, the turn is confirmed (Enter once more if not), and only then is the
// lead counted as woken; the news itself stays for `radar events` and the turn's end.
export default {
  id: "lead-wake-unsent",
  incident:
    "2026-12-04: every conductor wake carrying 7 to 13 updates was logged as sent but never reached the lead's conversation; its Enter was swallowed and the news marked delivered",
  start: { start: "2026-12-04T19:00:00Z", maxWorkers: 3 },
  async run(sim) {
    leadCursor(sim.db);
    const tab = new FakeLeadTab();
    tab.workOnSubmit = true;
    const waker = new LeadWaker({ db: sim.db, cfg: { leadWake: "watch", leadWakeEveryMs: 180_000 }, log: sim.c.log }, tab, {
      pause: async () => {},
    });
    for (let i = 1; i <= 13; i++) sim.work(sim.ticket(`Catalog filter ${i}`).id);
    assert.equal(leadEvents(sim.db, leadCursor(sim.db)).items.length, 13);

    sim.advance("40s");
    tab.swallow = 1; // the Enter is lost, as it was
    assert.equal(await waker.tick(sim.now()), null, "first look: the box has to hold still");
    sim.advance("5s");
    const text = await waker.tick(sim.now());
    assert.equal(text, "[conductor] 13 updates waiting: radar events", "one short line, never the updates themselves");
    assert.deepEqual(tab.sent, [text], "it went in");
    assert.equal(tab.enters, 2, "Enter once more when the turn didn't start");
    assert.deepEqual(
      deliveries(sim).map((d) => [d.actor, d.via, d.outcome, d.retried ?? false]),
      [["conductor", "wake", "delivered", true]],
    );
    assert.equal(leadEvents(sim.db, leadCursor(sim.db)).items.length, 13, "the news waits for radar events or the turn's end");
    sim.advance("5m");
    assert.equal(await waker.tick(sim.now()), null, "woken about these once");

    tab.answer("Reviewed the catalog filters.");
    sim.work(sim.ticket("Catalog filter 14").id);
    sim.advance("1m");
    tab.status = "blocked";
    await waker.tick(sim.now());
    sim.advance("5s");
    assert.equal(await waker.tick(sim.now()), null, "a tab waiting on the person's answer gets nothing typed");
    assert.equal(tab.typed.length, 1);

    tab.status = "idle"; // the box sat empty and still all along: it types at once
    tab.swallow = 2; // lost twice: a failure, in the event log
    assert.equal(await waker.tick(sim.now()), null);
    assert.equal(deliveries(sim).at(-1)?.outcome, "failed");
    assert.equal(tab.box, "[conductor] 14 updates waiting: radar events", "left in the box");
    assert.ok(hasDraft(await tab.screen("p-lead")), "to anyone else, Radar's stuck line is a draft: the web UI won't type over it");

    sim.advance("5s");
    assert.equal(await waker.tick(sim.now()), "[conductor] 14 updates waiting: radar events", "its own stuck line: Enter again");
    assert.equal(tab.box, "");
    assert.deepEqual(
      deliveries(sim).map((d) => d.outcome),
      ["delivered", "failed", "delivered"],
    );
    sim.advance("5m");
    assert.equal(await waker.tick(sim.now()), null, "counted as woken only once it went in");
  },
} satisfies Incident;
