import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import { event } from "../../src/data/db.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { inboxItems } from "../../src/inbox/inbox.ts";
import { leadEvents } from "../../src/lead/wake.ts";
import { slotOfTicket, updateRepo } from "../../src/pool/pool.ts";
import { createStream, patchStream } from "../../src/tasks/streams.ts";
import { patchTicket, setStatus } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

// Local work that passes review lands on its trunk without waiting in the person's inbox.
const TRUNK = "radar/web-app--trunk";

/** One coder run on `title` that commits and hands back, then the gate passes it with one advisory finding. */
async function passedLocal(sim: Sim, title: string, o: { assignee?: string; meanwhile?: () => void } = {}) {
  const t = sim.ticket(title);
  patchTicket(sim.db, "human:sim", t.id, { land: "local", base: TRUNK, ...(o.assignee ? { assignee: o.assignee } : {}) });
  assert.deepEqual(await sim.tick(), [t.id]);
  const epoch = sim.get(t.id).claim_epoch;
  const slot = slotOfTicket(sim.db, t.id);
  assert.ok(slot);
  writeFileSync(join(slot.path, "order-history.ts"), `export const by = (u: string) => \`Recorded against \${u}.\`; // ${t.id}\n`);
  g(slot.path, "add", ".");
  g(slot.path, "commit", "-qm", "feat(order-history): gate the clear button on orders.clear");
  o.meanwhile?.();
  event(sim.db, `agent:worker-${t.id}`, "handback_pending", t.id, {
    epoch,
    handoff: "WHAT I DID: gated the clear button; legacy wording.",
  });
  const real = gateReviewers.make;
  gateReviewers.make = () => ({
    review: () => [
      {
        source: "claude/subscription/opus",
        findings: [
          {
            file: "order-history.ts",
            line: 1,
            kind: "simplicity",
            severity: "minor",
            summary: "long email addresses can overflow the card",
            failure_scenario: "a 60-character address",
          },
        ],
      },
    ],
    verify: () => ({ verdict: "plausible", reason: "cosmetic" }),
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
      usage: { ...NO_USAGE, costUsd: 3.1 },
      model: null,
      ms: 900_000,
      cwd: slot.path,
    };
    const { quick } = await api.ended(end);
    await api.finish({ ...end, quick });
  } finally {
    gateReviewers.make = real;
  }
  return sim.get(t.id);
}

export default {
  id: "passed-local-waits-on-person",
  incident:
    "2026-12-02: a ticket passed review clean on the ui stream's local trunk and sat in the person's inbox, though nothing in it needed them; only the lead lands local work.",
  start: { start: "2026-12-02T17:20:00Z", maxWorkers: 1 },
  async run(sim) {
    g(sim.w.clone, "branch", TRUNK, "main");
    const ctx = { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, actor: "human:sim" as const };

    // By default it's the lead's to land, and Radar lands it at once. Off the inbox; the lead hears it's done.
    const a = await passedLocal(sim, "Order history: gate the clear button");
    assert.equal(a.status, "done", "landed");
    assert.match(g(sim.w.clone, "log", "-1", "--format=%s", TRUNK), /gate the clear button on orders.clear/, "its commit is on the trunk");
    assert.ok(!inboxItems(ctx).some((i) => i.id === a.id), "not in the person's inbox");
    assert.ok(
      leadEvents(sim.db, 0).items.some((i) => i.text.includes(a.id) && /Radar landed it on radar\/web-app--trunk/.test(i.text)),
      "the lead hears it landed",
    );

    // Work that doesn't apply on the trunk any more goes back to its worker to rebase, not to the lead.
    const x = await passedLocal(sim, "Order history: show who cleared it", {
      meanwhile: () => {
        // While it ran, other work changed the same line on the trunk.
        g(sim.w.clone, "checkout", "-q", TRUNK);
        writeFileSync(join(sim.w.clone, "order-history.ts"), "export const by = (u: string) => u; // someone else's change\n");
        g(sim.w.clone, "commit", "-qam", "feat(order-history): plain names");
        g(sim.w.clone, "checkout", "-q", "main");
      },
    });
    assert.equal(x.status, "todo", "back on the queue");
    assert.match(x.handoff ?? "", /## Rebase onto radar\/web-app--trunk[\s\S]*conflicts in order-history.ts/);
    assert.ok(leadEvents(sim.db, 0).items.some((i) => i.text.includes(x.id) && /back to its worker to rebase/.test(i.text)));
    setStatus(sim.db, "human:sim", x.id, "cancelled");

    // A stream that says the person lands its work: the inbox.
    createStream(sim.db, "human:sim", sim.c.cfg.maxWorkers, "ui", { match: { bases: [TRUNK] }, land_by: "person" });
    const b = await passedLocal(sim, "Order history: wrap long emails");
    assert.equal(b.assignee, null);
    assert.ok(
      inboxItems(ctx).some((i) => i.id === b.id),
      "the person lands it",
    );

    // The stream's says over the repo's either way.
    updateRepo(sim.w.pc, "clone", { land_by: "person" });
    patchStream(sim.db, "human:sim", sim.c.cfg.maxWorkers, "ui", { land_by: "lead" });
    assert.equal((await passedLocal(sim, "Order history: empty state")).status, "done", "the lead's: landed");

    // A ticket someone assigned by hand stays theirs.
    assert.equal((await passedLocal(sim, "Order history: sort order", { assignee: "sam" })).assignee, "sam");

    // Anything else that stops it landing (its trunk gone) is the lead's, and the lead hears why, once.
    const y = await passedLocal(sim, "Order history: export", { meanwhile: () => g(sim.w.clone, "branch", "-D", TRUNK) });
    assert.equal(y.status, "review");
    assert.equal(y.assignee, "lead");
    const told = leadEvents(sim.db, 0).items.filter((i) => i.text.includes(y.id));
    assert.deepEqual(
      told.map((i) => i.kind),
      ["land_failed"],
      `one line, from the failure itself: ${JSON.stringify(told.map((i) => i.text))}`,
    );
    assert.match(told[0]?.text ?? "", /couldn't land it \(.+\): yours to land \(radar trunk land/);
  },
} satisfies Incident;
