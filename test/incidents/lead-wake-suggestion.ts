import assert from "node:assert/strict";
import { event } from "../../src/data/db.ts";
import { LeadWaker, leadCursor, leadEvents, leadNews } from "../../src/lead/wake.ts";
import { FakeLeadTab } from "../fakes.ts";
import type { Incident } from "../sim.ts";

const deliveries = (sim: Parameters<Incident["run"]>[0]) =>
  (sim.db.prepare("SELECT payload FROM events WHERE kind = 'lead_message' ORDER BY seq").all() as { payload: string }[]).map(
    (r) => JSON.parse(r.payload) as { outcome: string; why?: string },
  );

const setupFailed = (sim: Parameters<Incident["run"]>[0], ticket: string) =>
  event(sim.db, "machine:local", "setup_failed", ticket, {
    machine: "local",
    repo: "clone",
    step: "up",
    output: 'compose file "app/compose.yaml" is invalid: open app/compose.yaml: no such file or directory',
    retry_at: sim.now() + 10 * 60_000,
  });

// The prompt suggestion a harness draws dim in an empty input box is no one's draft: the lead is woken over it, and
// Radar never presses Enter on a box holding only the suggestion, which would send it as the person's words.
export default {
  id: "lead-wake-suggestion",
  incident:
    "2026-12-08: after each of the lead's turns Claude Code drew a dim prompt suggestion in its empty input box; the waker read it as the person's unsent text and deferred, so a repo whose up step failed on every run went unreported all night",
  start: { start: "2026-12-08T07:20:00Z", maxWorkers: 3 },
  async run(sim) {
    leadCursor(sim.db);
    const tab = new FakeLeadTab();
    tab.workOnSubmit = true;
    tab.suggestAfterTurn = "run the tests again";
    tab.answer("Two PRs have rounds queued.");
    const waker = new LeadWaker({ db: sim.db, cfg: { leadWake: "watch", leadWakeEveryMs: 180_000 }, log: sim.c.log }, tab, {
      pause: async () => {},
    });
    const t = sim.ticket("PR #12: tidy the settings page");
    setupFailed(sim, t.id);

    for (let i = 0; i < 20 && tab.sent.length === 0; i++) {
      await waker.tick(sim.now());
      sim.advance("15s");
    }
    assert.deepEqual(
      deliveries(sim).map((d) => d.outcome),
      ["delivered"],
      "the dim suggestion is an empty box: the lead is woken, nothing deferred",
    );
    assert.equal(tab.sent.length, 1);
    assert.match(tab.sent[0] ?? "", /^\[conductor\]/, "what went in is Radar's line");
    assert.ok(!tab.sent.includes("run the tests again"), "the suggestion was never sent");
    // The woken lead's turn ends, its stop hook handing over the news, and the suggestion shows again.
    assert.match(leadNews(sim.db, "turn-end"), /clone's up step failed on local/, "the lead hears the step failed");
    tab.answer("Looking into the failed up step.");

    // Radar's next line is lost on its way in: the retry Enter would send the suggestion, so it isn't pressed, and the
    // delivery is a failure, tried again on a later wake.
    sim.advance("4m");
    setupFailed(sim, t.id);
    tab.drop = 1;
    for (let i = 0; i < 20 && deliveries(sim).length < 2; i++) {
      await waker.tick(sim.now());
      sim.advance("15s");
    }
    assert.equal(deliveries(sim)[1]?.outcome, "failed", "a line that never landed is a failed delivery");
    assert.equal(tab.sent.length, 1, "no Enter on a box holding only the suggestion");
    assert.ok(!tab.sent.includes("run the tests again"));
    assert.equal(leadEvents(sim.db, leadCursor(sim.db)).items.length, 1, "its news is still waiting");
  },
} satisfies Incident;
