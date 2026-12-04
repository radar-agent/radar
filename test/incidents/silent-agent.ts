import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { runWorker } from "../../src/conductor/worker-api.ts";
import { event } from "../../src/data/db.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import type { Raw } from "../../src/review/gate.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

/** Runs a worker on the claimed ticket with a stand-in agent that never says anything (`sleep`), moves the clock past
 *  the silence limit once the agent is up, and waits (in real time, at most `ms`) for the run to end. */
async function runSilent(sim: Sim, id: string, o: { before?: () => void; ms?: number } = {}): Promise<number | "still running"> {
  const epoch = sim.get(id).claim_epoch;
  const c = { ...sim.wc, cfg: { ...sim.c.cfg, heartbeatMs: 50 } };
  process.env.RADAR_WORKER_COMMAND = JSON.stringify(["sh", "-c", "sleep 30"]);
  try {
    const run = runWorker(c, id, epoch);
    // The agent is up once its starting context is recorded (just before it's spawned).
    for (let i = 0; i < 100 && !sim.db.prepare("SELECT 1 FROM run_context WHERE ticket = ? AND epoch = ?").get(id, epoch); i++)
      await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300));
    o.before?.();
    sim.advance("21m");
    return await Promise.race([run, new Promise<"still running">((r) => setTimeout(() => r("still running"), o.ms ?? 8_000))]);
  } finally {
    delete process.env.RADAR_WORKER_COMMAND;
  }
}

// A worker's agent hung on a command that never returned: it printed nothing and made no tool call, while the worker
// went on heart-beating, so the run never ended, its checkout stayed taken and its pane stayed open, for hours. Another
// handed back for review and then sat at its prompt: only handback_pending was written, heartbeats went on, and it
// was never reaped either.
export default {
  id: "silent-agent",
  incident:
    "2026-12-03 09:10: a worker's agent sat silent on a hung command for hours, heart-beating, so its run, checkout and pane were never freed; another lingered at its prompt after handing back.",
  start: { start: "2026-12-03T09:00:00Z", maxWorkers: 2 },
  async run(sim) {
    const hung = sim.ticket("Speed up the search index rebuild");
    const lingers = sim.ticket("Show the plan name on the account page");
    assert.deepEqual((await sim.tick()).sort(), [hung.id, lingers.id].sort());

    // 1. Silent for longer than workerIdleMinutes (20): stopped, its ticket back on the queue as a failed attempt.
    const pane = sim.paneOf(hung.id);
    assert.ok(pane);
    const code = await runSilent(sim, hung.id);
    assert.notEqual(code, "still running", "the silent agent was stopped");
    const after = sim.get(hung.id);
    assert.equal(after.status, "todo");
    assert.match(after.last_error ?? "", /silent for 2\d minutes/);
    assert.equal(after.attempts, 1, "a failed attempt, not a free one");
    assert.equal(sim.count("worker_idle"), 1, "the stop is recorded");
    const exit = sim.db.prepare("SELECT payload FROM events WHERE kind = 'agent_exit' AND ticket = ?").get(hung.id) as { payload: string };
    assert.equal(JSON.parse(exit.payload).quick, false, "not a quick death: no hold");
    assert.equal(sim.count("workers_held"), 0);
    // Its pane closes once the failed grace has passed.
    sim.advance("16m");
    await sim.tick();
    assert.ok(!sim.herdr.isOpen(pane.pane_id), "its pane is closed");

    // 2. Handed back, then lingered: stopped, and its hand-back goes on through the gate.
    const epoch = sim.get(lingers.id).claim_epoch;
    const slot = slotOfTicket(sim.db, lingers.id);
    assert.ok(slot);
    writeFileSync(join(slot.path, "account.ts"), "export const plan = (p: { name: string }) => p.name;\n");
    g(slot.path, "add", ".");
    g(slot.path, "commit", "-qm", "feat: plan name on the account page");
    const finding: Raw = {
      file: "account.ts",
      line: 1,
      kind: "correctness",
      severity: "important",
      summary: "a free account has no plan",
      failure_scenario: "the page throws for free accounts",
    };
    const real = gateReviewers.make;
    gateReviewers.make = () => ({
      review: () => [{ source: "claude/subscription/opus", findings: [finding] }],
      verify: () => ({ verdict: "confirmed", reason: "traced it" }),
    });
    try {
      const lingered = await runSilent(sim, lingers.id, {
        before: () => event(sim.db, `agent:worker-${lingers.id}`, "handback_pending", lingers.id, { epoch, handoff: "Plan name shown." }),
      });
      assert.notEqual(lingered, "still running", "the lingering agent was stopped");
    } finally {
      gateReviewers.make = real;
    }
    const handed = sim.get(lingers.id);
    assert.equal(handed.status, "todo", "the gate ran on its hand-back: back as a round");
    assert.equal(handed.last_error, null, "a round, not a failure");
    assert.match(handed.handoff ?? "", /a free account has no plan/);
  },
} satisfies Incident;
