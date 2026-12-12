import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import type { Incident } from "../sim.ts";

// A heartbeat that can't write because another process holds the database's write lock hasn't lost its claim.
export default {
  id: "busy-db-heartbeat",
  incident:
    "2026-12-11: with four workers, the conductor and the lead all writing, heartbeats failed with 'database is locked'; each worker read that as a lost claim and stopped its agent mid-run (17 minutes of work, three tickets), though no one else had claimed them.",
  start: { start: "2026-12-11T07:55:00Z", maxWorkers: 1 },
  async run(sim) {
    const t = sim.ticket("Proofs: one manifest file per proof");
    assert.deepEqual(await sim.tick(), [t.id]);
    const epoch = sim.get(t.id).claim_epoch;
    const api = new LocalWorkerApi(sim.wc, t.id, epoch);
    assert.equal(await api.heartbeat(), "ok");

    // Another process (the hub, a hook, the lead's command) holds the write lock past this one's busy timeout.
    sim.db.exec("PRAGMA busy_timeout = 50");
    const other = new DatabaseSync(sim.w.home.db);
    other.exec("BEGIN IMMEDIATE");
    let beat: unknown;
    try {
      beat = await api.heartbeat();
    } catch (e) {
      beat = e;
    } finally {
      other.exec("ROLLBACK");
      other.close();
    }
    assert.notEqual(beat, "lost", "a busy database isn't a lost claim: the worker keeps its agent running");
    assert.match(String(beat), /database is locked/, "the beat failed, and says why");
    assert.equal(sim.get(t.id).claimed_by, `worker-${t.id}`, "the claim is still the run's");

    // The lock is gone: the next beat renews the claim.
    assert.equal(await api.heartbeat(), "ok");
    assert.equal(sim.get(t.id).claim_epoch, epoch);
  },
} satisfies Incident;
