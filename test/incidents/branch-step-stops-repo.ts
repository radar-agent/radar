import assert from "node:assert/strict";
import { leadEvents } from "../../src/lead/wake.ts";
import { unhealthy } from "../../src/machines/health.ts";
import type { Incident } from "../sim.ts";

const MISSING = 'compose file "app/compose.yaml" is invalid: open app/compose.yaml: no such file or directory';

// A checkout step that fails because a branch lacks what it needs holds back that branch's ticket, not the repo: on
// the only machine, the repo's other tickets still start, and the lead is told it's the step, for the person.
export default {
  id: "branch-step-stops-repo",
  incident:
    "2026-12-08: a new up step needed a compose file only the base had; the first two tickets to run were on older branches, each failure ruled the only machine out for the repo, and none of its seventeen tickets ran all night",
  start: { start: "2026-12-09T07:20:00Z", poolSize: 2, maxWorkers: 2 },
  async run(sim) {
    const old1 = sim.ticket("PR #12: tidy the settings page");
    const old2 = sim.ticket("PR #13: show the due date on invoices");
    sim.start(old1.id);
    sim.setupFails(old1.id, "up", MISSING);
    sim.advance("1m");
    sim.start(old2.id);
    sim.setupFails(old2.id, "up", MISSING);
    sim.advance("1m");

    assert.equal(unhealthy(sim.db, "local", "clone"), null, "the only machine still takes the repo's work");
    for (const t of [old1, old2]) {
      const after = sim.get(t.id);
      assert.ok(sim.queued(t.id), "back for its next worker");
      assert.equal(after.attempts, 0, "no attempt spent");
      assert.ok(after.defer_until && after.defer_until > sim.now(), `${t.id} waits on its own`);
    }

    const fresh = sim.ticket("Add a test runner");
    assert.deepEqual(await sim.nextStart("5m"), [fresh.id], "a ticket that can ready its checkout starts");

    const news = leadEvents(sim.db, 0)
      .items.map((i) => i.text)
      .join("\n");
    assert.match(news, new RegExp(`Only ${old1.id} waits.*tell them the step should skip what isn't there`));
    assert.match(news, /It failed for other tickets too.*tell the person now/);
  },
} satisfies Incident;
