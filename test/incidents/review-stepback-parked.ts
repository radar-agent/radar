import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import { situation } from "../../src/context/situation.ts";
import { event } from "../../src/data/db.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import { rejectProposal } from "../../src/tasks/proposals.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

/** One run of `id` through the conductor: the worker commits, hands back, and the gate reads it. The reviewers find
 *  the same verified correctness bug every time. */
async function blockedRun(sim: Sim, id: string, n: number) {
  assert.deepEqual(await sim.nextStart(), [id], `${id} starts (run ${n})`);
  const epoch = sim.get(id).claim_epoch;
  sim.advance("20m"); // the worker's run
  const slot = slotOfTicket(sim.db, id);
  assert.ok(slot);
  writeFileSync(join(slot.path, "retry.ts"), `export const backoff = (n: number) => 2 ** n * 100; // try ${n}\n`);
  g(slot.path, "add", ".");
  g(slot.path, "commit", "-qm", `fix(sync): back off between retries (try ${n})`);
  event(sim.db, `agent:worker-${id}`, "handback_pending", id, { epoch, handoff: `Try ${n}: exponential backoff.` });
  const real = gateReviewers.make;
  gateReviewers.make = () => ({
    review: () => [
      {
        source: "claude/subscription/opus",
        findings: [
          {
            file: "retry.ts",
            line: 1,
            kind: "correctness",
            severity: "major",
            summary: "the backoff never caps, so a long outage waits for hours",
            failure_scenario: "twenty failed tries in a row",
          },
        ],
      },
    ],
    verify: () => ({ verdict: "confirmed", reason: "no cap in the code" }),
  });
  try {
    const api = new LocalWorkerApi(sim.wc, id, epoch);
    const end = {
      code: 0,
      why: "",
      harnessError: "",
      stopped: null,
      lastWords: "",
      steps: [],
      usage: NO_USAGE,
      model: null,
      ms: 600_000,
      cwd: slot.path,
    };
    const { quick } = await api.ended(end);
    await api.finish({ ...end, quick });
  } finally {
    gateReviewers.make = real;
  }
}

/** Three blocked reviews: the third steps back, and the ticket parks behind it. Returns the step-back's id. */
async function untilStepBack(sim: Sim, id: string, from: number): Promise<string> {
  const before = new Set(sim.stepBacks().map((s) => s.id));
  for (let n = from; n < from + 3; n++) await blockedRun(sim, id, n);
  const back = sim.stepBacks().find((s) => !before.has(s.id));
  assert.ok(back, "the third blocked review steps back");
  assert.equal(sim.get(id).status, "backlog", "parked behind its step-back");
  return back.id;
}

export default {
  id: "review-stepback-parked",
  incident:
    "2026-12: a ticket the review gate stepped back on stayed in backlog after the lead accepted the step-back's proposal; nothing read the step-back's ticket: label back.",
  start: { start: "2026-12-05T09:00:00Z", maxWorkers: 1 },
  async run(sim) {
    const t = sim.ticket("Sync: back off between retries");
    const first = await untilStepBack(sim, t.id, 1);
    assert.match(
      situation(sim.wc),
      new RegExp(`Parked behind a review step-back: 1: ${t.id} .* waits on ${first}`),
      "the lead sees it waits",
    );

    // The step-back proposes; the lead accepts. The ticket goes back on the queue with the step-back's case.
    assert.deepEqual(await sim.nextStart(), [first]);
    sim.end(first, { propose: "Cap the backoff at 30s and add a jitter; the retry loop itself is fine." });
    sim.accept(first, "the cap is the missing piece");
    assert.equal(sim.get(first).status, "done");
    assert.equal(sim.get(t.id).status, "todo", "decided: back on the queue");
    assert.match(sim.get(t.id).handoff, /Cap the backoff at 30s/, "with the step-back's proposal");
    assert.doesNotMatch(situation(sim.wc), /Parked behind a review step-back/);

    // Its next blocked review is round 1 again, not another step-back at once.
    await blockedRun(sim, t.id, 4);
    assert.equal(sim.get(t.id).status, "todo", "a round, not a step-back");
    assert.equal(sim.stepBacks().length, 1);

    // Rejected: back on the queue with the reason, and the step-back closes.
    await blockedRun(sim, t.id, 5);
    await blockedRun(sim, t.id, 6);
    const second = sim.stepBacks().at(-1)?.id as string;
    assert.notEqual(second, first);
    assert.equal(sim.get(t.id).status, "backlog");
    assert.deepEqual(await sim.nextStart(), [second]);
    sim.end(second, { propose: "Rewrite the sync client from scratch." });
    rejectProposal(sim.db, "agent:lead", second, "too big; cap the backoff instead");
    assert.equal(sim.get(second).status, "cancelled");
    assert.equal(sim.get(t.id).status, "todo");
    assert.match(sim.get(t.id).handoff, /too big; cap the backoff instead/);

    // Closed by a plain status change (the person cancels it before it runs): the ticket is released too.
    const third = await untilStepBack(sim, t.id, 7);
    sim.cancel(third);
    assert.equal(sim.get(t.id).status, "todo", "cancelled step-back: back on the queue");
    assert.deepEqual(await sim.tick(), [t.id], "and it runs");
  },
} satisfies Incident;
