import assert from "node:assert/strict";
import * as herdrPanes from "../../src/data/tables/herdr-panes.ts";
import * as jobRuns from "../../src/data/tables/job-runs.ts";
import type { Incident } from "../sim.ts";

// Herdr split the workers tab for a new worker, then `herdr pane run` failed (the new pane's shell never came up). The
// conductor released the claim as a failed start, but no workers row was ever written, so nothing knew about the pane:
// an empty shell in the workers tab until `radar stop`. The same day the scheduled sleep job failed, and its pane
// (which closes itself only when the job succeeds) stayed too.
export default {
  id: "pane-orphan-launch",
  incident:
    "2026-12-03 14:05: a worker's pane opened but its command never ran; the start failed, no row recorded the pane, and it stayed open. A failed sleep job's pane stayed beside it.",
  start: { start: "2026-12-03T14:00:00Z", maxWorkers: 1, schedule: [{ job: "sleep", everyHours: 24 }] },
  async run(sim) {
    const t = sim.ticket("Add the export button to the reports page");
    sim.herdr.failRun = "shell not ready";
    const started = await sim.tick(); // the sleep job's pane fails the same way, and the conductor carries on
    assert.deepEqual(started, [], "the start failed");
    assert.equal(sim.get(t.id).status, "todo");
    const orphan = sim.paneOf(t.id, 1);
    assert.ok(orphan, "the pane was recorded before its command was run");
    assert.ok(sim.herdr.isOpen(orphan.pane_id), "and Herdr still has it");
    sim.herdr.failRun = null;

    // The next start works; the orphan is closed once its grace has passed, and the new worker's pane is left alone.
    sim.advance("61s");
    await sim.tick();
    assert.ok(!sim.herdr.isOpen(orphan.pane_id), "the orphan is closed");
    assert.equal(sim.get(t.id).status, "in_progress");
    const live = sim.paneOf(t.id);
    assert.ok(live && sim.herdr.isOpen(live.pane_id), "the running worker's pane stays");

    // A scheduled job whose run failed: its pane is closed after the failed grace, not left until radar stop.
    const job = herdrPanes.find(sim.db, { kind: "job", job: "sleep" }, { order: [["opened_at", "desc"]] });
    assert.ok(job, "the sleep job's pane was recorded");
    jobRuns.insert(sim.db, { job: "sleep", at: sim.now(), status: "partial", note: "2 edits, 0 deltas" }); // as the sleep pass records it
    sim.advance("14m");
    await sim.tick();
    assert.equal(herdrPanes.get(sim.db, job.id)?.closed_at, null, "kept while the person may still read what failed");
    sim.advance("2m");
    await sim.tick();
    assert.notEqual(herdrPanes.get(sim.db, job.id)?.closed_at, null, "closed after the failed grace");
  },
} satisfies Incident;
