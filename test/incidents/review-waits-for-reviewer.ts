import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { handBack } from "../../src/conductor/handback.ts";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import { draftPath } from "../../src/tasks/pr-draft.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

const REVIEWER = "grok/cursor/grok-4.7@high";

/** `radar done` from the worker on `id` (a commit when `line` is given), then its run ends and the hub settles it. The
 *  reviewers run when one can (none can: an empty review); returns how many reviews ran. */
async function handsBack(sim: Sim, id: string, line: string | null, canReview: boolean) {
  const slot = slotOfTicket(sim.db, id);
  assert.ok(slot);
  if (line !== null) {
    writeFileSync(join(slot.path, "orders.ts"), `${line}\n`);
    g(slot.path, "add", ".");
    g(slot.path, "commit", "-qm", "feat(orders): export the orders table as CSV");
    writeFileSync(draftPath(sim.w.home, id), "# Export orders as CSV\n\nThe orders table gets a CSV export.\n");
  }
  const epoch = sim.get(id).claim_epoch;
  const r = handBack({ ...sim.wc, actor: `agent:worker-${id}` }, id, {
    to: "review",
    outcome: null,
    own: true,
    epoch,
    remote: null,
    remoteFiles: [],
    handoff: "Orders export as CSV.",
  });
  assert.equal(r.done, "pending", JSON.stringify(r));
  let reviews = 0;
  const real = gateReviewers.make;
  gateReviewers.make = () => ({
    review: () => {
      if (!canReview) return [];
      reviews++;
      return [{ source: REVIEWER, findings: [] }];
    },
    verify: () => ({ verdict: "plausible", reason: "" }),
  });
  try {
    const api = new LocalWorkerApi(sim.wc, id, epoch);
    const end = { code: 0, why: "", harnessError: "", stopped: null, lastWords: "", steps: [], usage: NO_USAGE, model: null, ms: 600_000 };
    const { quick } = await api.ended({ ...end, cwd: slot.path });
    await api.finish({ ...end, cwd: slot.path, quick });
  } finally {
    gateReviewers.make = real;
  }
  return reviews;
}

export default {
  id: "review-waits-for-reviewer",
  incident:
    "2026-12-20: every model the code reviewer runs on was at its usage limit when a worker handed back. The review gate " +
    "found no reviewer, the ticket went to review saying it wasn't reviewed, and nothing brought it back: it sat for 24 " +
    "hours, with two more the same way, until the lead noticed.",
  start: {
    start: "2026-12-20T09:00:00Z",
    maxWorkers: 1,
    routes: { "code-reviewer": [REVIEWER], "*": ["claude/subscription/opus"] },
    catalog: { models: { "grok/cursor/grok-4.7": { enabled: false } } },
  },
  // The reviewer's only model is switched off here rather than at its limit: either way no configuration of the code
  // reviewer can start (routeForWork), which is what the gate and the retry ask. Its harness counts as installed, so
  // switching it back on is all a reviewer needs, on any machine.
  async run(sim) {
    sim.installHarnesses();
    const t = sim.ticket("Dashboard: export the orders table as CSV");
    assert.deepEqual(await sim.tick(), [t.id]);
    await handsBack(sim, t.id, "export const toCsv = (rows: string[][]) => rows.map((r) => r.join(',')).join('\\n');", false);
    assert.equal(sim.get(t.id).status, "review");
    assert.match(sim.get(t.id).handoff ?? "", /Not reviewed yet: no reviewer can run now/);
    assert.equal(sim.count("review_waiting"), 1, "it says it waits for a reviewer");

    // While none can run, it waits: nothing restarts its worker.
    sim.advance("2h");
    assert.deepEqual(await sim.tick(), []);
    assert.equal(sim.get(t.id).status, "review");

    // A reviewer can run again: the ticket goes back to its worker, which hands the same change back, and the review runs.
    const models = sim.c.cfg.catalog?.models as Record<string, { enabled: boolean }>;
    models["grok/cursor/grok-4.7"] = { enabled: true };
    assert.deepEqual(await sim.tick(), [t.id], "back through review once a reviewer can run");
    assert.equal(sim.count("review_retry"), 1);
    assert.match(sim.get(t.id).handoff ?? "", /hand it back as it is/);
    assert.equal(await handsBack(sim, t.id, null, true), 1, "the unchanged head is reviewed now");
    assert.equal(sim.count("review_waiting"), 1);
    assert.match(sim.get(t.id).handoff ?? "", /## Review: passed/);
  },
} satisfies Incident;
