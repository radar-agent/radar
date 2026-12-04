import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import { event } from "../../src/data/db.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { nowMs } from "../../src/lib/time.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import type { Raw } from "../../src/review/gate.ts";
import { staleClaims } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const finding = (n: number): Raw => ({
  file: "loans.ts",
  line: n * 10,
  kind: "correctness",
  severity: "important",
  summary: `finding ${n}`,
  failure_scenario: "a loan renews twice",
});

// Times invented. The coder handed back and exited seconds later; the gate's reviewer and verifiers ran in the worker
// for longer than the 5-minute lease, and the conductor reaped the ticket ("lease expired: the worker stopped sending
// heartbeats"). Its first run went the same way: exit, reaped five minutes later, verdict five minutes after that.
export default {
  id: "gate-outlives-lease",
  incident:
    "2026-12-01: a ticket was reaped for an expired lease while its review gate was still running in the worker, after a long coder run; its verdict landed after the ticket was written off.",
  start: { start: "2026-12-02T05:07:11Z", maxWorkers: 1 },
  async run(sim) {
    const t = sim.ticket("Design system Loans: one action-sheet pattern for the loan row actions");
    assert.deepEqual(await sim.tick(), [t.id]);
    const epoch = sim.get(t.id).claim_epoch;
    const slot = slotOfTicket(sim.db, t.id);
    assert.ok(slot, "it runs in a checkout");
    writeFileSync(join(slot.path, "loans.ts"), "export const renew = (l: string) => l;\n");
    g(slot.path, "add", ".");
    g(slot.path, "commit", "-qm", "feat: one action sheet");
    sim.advance("45m");
    await sim.tick(); // the worker heartbeats while its agent runs
    // The agent hands back (`radar done`), then exits. From here the worker is inside the gate, synchronously: its
    // heartbeat timer can't fire, so only what the hand-back itself renews keeps the claim.
    event(sim.db, `agent:worker-${t.id}`, "handback_pending", t.id, { epoch, handoff: "WHAT I DID: 8 commits." });
    sim.silent.add(t.id);

    // The reviewer takes 4 minutes and each of the four verifiers 3: 16 minutes in all, past the 5-minute lease.
    // After each step, would the conductor's next tick reap the ticket?
    const reapedDuring: string[] = [];
    const watch = (step: string) => {
      if (staleClaims(sim.db, nowMs()).some((x) => x.id === t.id)) reapedDuring.push(step);
    };
    const real = gateReviewers.make;
    gateReviewers.make = () => ({
      review: () => {
        sim.advance("4m");
        watch("review");
        return [{ source: "claude/subscription/opus", findings: [1, 2, 3, 4].map(finding) }];
      },
      verify: ({ finding: f }) => {
        sim.advance("3m");
        watch(`verify ${f.summary}`);
        return { verdict: "confirmed", reason: "traced it" };
      },
    });
    try {
      const api = new LocalWorkerApi({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log }, t.id, epoch);
      const end = {
        code: 0,
        why: "",
        harnessError: "",
        stopped: null,
        lastWords: "",
        steps: [],
        usage: { ...NO_USAGE, costUsd: 20.38 },
        model: null,
        ms: 2_732_456,
        cwd: slot.path,
      };
      const { quick } = await api.ended(end);
      await api.finish({ ...end, quick });
    } finally {
      gateReviewers.make = real;
    }

    assert.deepEqual(reapedDuring, [], "the claim held through every step of the gate");
    const after = sim.get(t.id);
    assert.equal(after.status, "todo", "back as a round with the four findings");
    assert.match(after.handoff ?? "", /finding 1/);
    const reaped = sim.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE ticket = ? AND kind = 'released' AND payload LIKE '%lease expired%'")
      .get(t.id) as { n: number };
    assert.equal(reaped.n, 0, "never reaped");
    await sim.tick();
    assert.equal(sim.count("gate"), 1, "one gate, its verdict kept");
  },
} satisfies Incident;
