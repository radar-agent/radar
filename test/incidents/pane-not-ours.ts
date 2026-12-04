import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

// Radar's workers kept only a bare pane id, and Herdr hands ids out again after it restarts: closing "the worker's pane"
// by id could close a pane the person had opened since. The sweep closes only panes Radar recorded, after checking that
// Herdr's pane with that id is still the one it opened (workspace, tab, label).
export default {
  id: "pane-not-ours",
  incident:
    "2026-12-03 16:20: after Herdr restarted, a finished worker's pane id belonged to a pane the person had opened in the workspace; tidying by id alone would have closed it.",
  start: { start: "2026-12-03T16:00:00Z", maxWorkers: 2 },
  async run(sim) {
    // Someone's own pane in Radar's workspace, labelled like a worker's: Radar never recorded it, so it's never touched.
    const a = sim.ticket("Rename the billing helpers");
    assert.deepEqual(await sim.tick(), [a.id]);
    sim.herdr.personOpens(sim.c.cfg.workspace, "notes", "Rename the billing helpers · rd-notmine");

    // Herdr restarts mid-run with the same workspace id: every pane is gone and ids start over. The person opens a pane,
    // which gets the id (and tab id) the worker's pane had.
    const recorded = sim.paneOf(a.id);
    assert.ok(recorded);
    sim.herdr.restart({ sameIds: true });
    const reused = sim.herdr.personOpens(sim.c.cfg.workspace, "scratch", "my shell");
    assert.equal(reused.pane_id, recorded.pane_id, "Herdr gave the same id to another pane");

    sim.advance("30m");
    sim.end(a.id, { exit: 1, why: "TypeError: cannot read properties of undefined", ms: 1_800_000, usd: 2.1 });
    sim.advance("16m");
    await sim.tick();
    assert.ok(sim.herdr.isOpen(reused.pane_id), "the pane that took the worker's id is left alone");
    assert.ok(!sim.herdr.closed.includes(reused.pane_id));
    assert.equal(sim.paneOf(a.id, recorded.epoch as number)?.closed_how, "gone", "the worker's own pane is gone, and recorded so");

    // After the restart, a pane the person opens next to a running worker is never closed, however long it stays.
    const b = sim.ticket("Fix the date picker's time zone");
    await sim.nextStart();
    const mine = sim.herdr.personOpens(sim.c.cfg.workspace, "notes", `Fix the date picker's time zone · ${b.id}`);
    sim.end(b.id, { done: true });
    await sim.run("30m");
    assert.ok(sim.herdr.isOpen(mine.pane_id), "a pane Radar didn't open is never closed");
    assert.deepEqual(sim.herdr.closed, [sim.paneOf(b.id, sim.get(b.id).claim_epoch)?.pane_id], "Radar closed its own pane, and only that");
  },
} satisfies Incident;
