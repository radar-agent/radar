import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

// A pane close Herdr doesn't answer in time is tried again by a later sweep, not marked closed.
export default {
  id: "pane-close-fails",
  incident:
    "2026-12-03 10:41: a finished worker's pane close timed out in Herdr; it was marked closed anyway and stayed open in the workers tab for good.",
  start: { start: "2026-12-03T10:00:00Z", maxWorkers: 1 },
  async run(sim) {
    const t = sim.ticket("Tidy the settings page copy");
    assert.deepEqual(await sim.tick(), [t.id]);
    const pane = sim.paneOf(t.id);
    assert.ok(pane, "the pane was recorded when it opened");
    assert.ok(sim.herdr.isOpen(pane.pane_id));

    sim.advance("40m");
    sim.end(t.id, { done: true });
    sim.herdr.failClose = "no reply in 30000 ms";
    sim.advance("61s");
    await sim.tick();
    assert.ok(sim.herdr.isOpen(pane.pane_id), "Herdr didn't close it");
    const after = sim.paneOf(t.id, pane.epoch as number);
    assert.equal(after?.closed_at, null, "so it isn't marked closed");
    assert.match(after?.close_error ?? "", /no reply/, "the error is kept");

    // Herdr answers again: a later sweep, after the backoff, closes it.
    sim.herdr.failClose = null;
    await sim.tick();
    assert.ok(sim.herdr.isOpen(pane.pane_id), "not retried before its backoff");
    sim.advance("45s");
    await sim.tick();
    assert.ok(!sim.herdr.isOpen(pane.pane_id), "closed by the next sweep past the backoff");
    assert.equal(sim.paneOf(t.id, pane.epoch as number)?.closed_how, "closed");
  },
} satisfies Incident;
