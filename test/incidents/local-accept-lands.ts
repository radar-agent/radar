import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { handBack } from "../../src/conductor/handback.ts";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { inboxItems } from "../../src/inbox/inbox.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import { patchTicket } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

const TRUNK = "radar/shop--trunk";

/** A worker on `id` (started by the conductor) commits `file` and hands back, as `radar done` does. */
function commitAndHandBack(sim: Sim, id: string, file: string, outcome: "already-done" | null) {
  const slot = slotOfTicket(sim.db, id);
  assert.ok(slot, "the worker has a checkout");
  if (file) {
    writeFileSync(join(slot.path, file), `export const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0); // ${id}\n`);
    g(slot.path, "add", ".");
    g(slot.path, "commit", "-qm", "fix(cart): total an empty cart as zero");
  }
  const ctx = { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, actor: `agent:worker-${id}` };
  const epoch = sim.get(id).claim_epoch;
  const r = handBack(ctx, id, {
    to: "review",
    outcome,
    own: true,
    epoch,
    remote: null,
    remoteFiles: [],
    handoff: outcome ? "Already done: the cart totals zero now (see my commit)." : "Handed back for review as asked.",
  });
  return { r, epoch, slot };
}

/** The run's end on the worker's side: the gate reads the change (reviewers faked: no findings). */
async function runEnds(sim: Sim, id: string, epoch: number, cwd: string) {
  const real = gateReviewers.make;
  gateReviewers.make = () => ({
    review: () => [{ source: "claude/subscription/opus", findings: [] }],
    verify: () => ({ verdict: "plausible", reason: "" }),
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
      cwd,
    };
    const { quick } = await api.ended(end);
    await api.finish({ ...end, quick });
  } finally {
    gateReviewers.make = real;
  }
}

export default {
  id: "local-accept-lands",
  incident:
    "2026-12: a worker on a local-trunk ticket committed a fix and handed back --outcome already-done; the lead accepted it and the ticket closed, its commit neither reviewed nor landed on the trunk.",
  start: { start: "2026-12-05T10:00:00Z", maxWorkers: 1 },
  async run(sim) {
    g(sim.w.clone, "branch", TRUNK, "main");
    const t = sim.ticket("Cart: total an empty cart as zero");
    patchTicket(sim.db, "human:sim", t.id, { land: "local", base: TRUNK });
    assert.deepEqual(await sim.tick(), [t.id]);
    const first = commitAndHandBack(sim, t.id, "cart.ts", "already-done");
    assert.equal(first.r.done, "finished", "a proposal skips the gate: the lead decides it");
    assert.equal(sim.get(t.id).outcome, "already-done");

    // The lead agrees it's done. Its commit hasn't been reviewed and isn't on the trunk: it goes back for a plain
    // hand-back, which the gate reads and which then lands.
    const after = sim.accept(t.id, "the fix is right");
    assert.equal(after.status, "todo", "not closed while its commit is off the trunk");
    assert.equal(after.outcome, null);
    assert.match(after.handoff, /hand back with `radar done` \(no --outcome\)/);
    assert.doesNotMatch(g(sim.w.clone, "log", "-1", "--format=%s", TRUNK), /empty cart/, "nothing landed unreviewed");

    assert.deepEqual(await sim.tick(), [t.id]);
    const second = commitAndHandBack(sim, t.id, "", null);
    assert.equal(second.r.done, "pending", "the hand-back goes through the gate");
    await runEnds(sim, t.id, second.epoch, second.slot.path);
    assert.equal(sim.get(t.id).status, "done", "reviewed, then landed");
    assert.match(g(sim.w.clone, "log", "-1", "--format=%s", TRUNK), /total an empty cart as zero/, "its commit is on the trunk");
    assert.equal(sim.count("landed"), 1);

    // The person's inbox decides an old proposal the same way: a done there doesn't close it unlanded.
    const u = sim.ticket("Cart: round the total to cents");
    patchTicket(sim.db, "human:sim", u.id, { land: "local", base: TRUNK });
    assert.deepEqual(await sim.tick(), [u.id]);
    commitAndHandBack(sim, u.id, "cart-round.ts", "already-done");
    sim.advance("25h");
    await sim.tick();
    const ctx = { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, actor: "human:sim via ui" as const };
    const item = inboxItems(ctx).find((i) => i.id === u.id);
    assert.ok(item, "a day on, the proposal is the person's too");
    const done = item.actions.find((a) => a.key === "a");
    assert.ok(done);
    done.run(ctx);
    assert.equal(sim.get(u.id).status, "todo", "back for review, not closed");
  },
} satisfies Incident;
