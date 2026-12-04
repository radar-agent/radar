import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import { event } from "../../src/data/db.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import type { Raw } from "../../src/review/gate.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const finding: Raw = {
  file: "invoice.ts",
  line: 12,
  kind: "correctness",
  severity: "important",
  summary: "the total skips the last line item",
  failure_scenario: "an invoice with three items totals two",
};

// The review gate sent a worker's change back as a round: the run ended with its ticket back in todo, no error. That
// was read as a failure, so its pane stayed for the 15-minute failed grace while the next run of the same ticket opened
// beside it: two panes for one ticket, which looked like a leak.
export default {
  id: "round-pane-grace",
  incident:
    "2026-12-03 11:30: a gate round's finished run kept its pane for 15 minutes, as if it had failed, beside the next run of the same ticket.",
  start: { start: "2026-12-03T11:00:00Z", maxWorkers: 1 },
  async run(sim) {
    const t = sim.ticket("Invoices: total every line item");
    assert.deepEqual(await sim.tick(), [t.id]);
    const epoch = sim.get(t.id).claim_epoch;
    const first = sim.paneOf(t.id);
    const slot = slotOfTicket(sim.db, t.id);
    assert.ok(first && slot);
    writeFileSync(join(slot.path, "invoice.ts"), "export const total = (xs: number[]) => xs.slice(0, -1).reduce((a, b) => a + b, 0);\n");
    g(slot.path, "add", ".");
    g(slot.path, "commit", "-qm", "feat: invoice totals");
    sim.advance("20m");
    await sim.tick();
    event(sim.db, `agent:worker-${t.id}`, "handback_pending", t.id, { epoch, handoff: "Totals every line item." });

    const real = gateReviewers.make;
    gateReviewers.make = () => ({
      review: () => [{ source: "claude/subscription/opus", findings: [finding] }],
      verify: () => ({ verdict: "confirmed", reason: "traced it" }),
    });
    try {
      const api = new LocalWorkerApi(sim.wc, t.id, epoch);
      const end = {
        code: 0,
        why: "",
        harnessError: "",
        stopped: null,
        lastWords: "",
        steps: [],
        usage: { ...NO_USAGE, costUsd: 1.4 },
        model: null,
        ms: 1_200_000,
        cwd: slot.path,
      };
      const { quick } = await api.ended(end);
      await api.finish({ ...end, quick });
    } finally {
      gateReviewers.make = real;
    }
    assert.equal(sim.get(t.id).status, "todo", "back as a round");
    assert.equal(sim.get(t.id).last_error, null, "not a failure");

    // The round starts at once beside the finished run's pane; that pane closes after the short grace.
    assert.deepEqual(await sim.nextStart("1m"), [t.id]);
    assert.ok(sim.herdr.isOpen(first.pane_id), "both panes open for a moment");
    sim.advance("61s");
    await sim.tick();
    assert.ok(!sim.herdr.isOpen(first.pane_id), "the finished run's pane closed after tabGraceMs, not failedTabGraceMs");
    const second = sim.paneOf(t.id);
    assert.ok(second && sim.herdr.isOpen(second.pane_id), "the round's pane stays");
  },
} satisfies Incident;
