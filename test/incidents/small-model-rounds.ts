import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import { event } from "../../src/data/db.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import { finish } from "../../src/tasks/finish.ts";
import { blockersOf, patchTicket } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

const BOX = "pi/llamacpp/local";

/** The route the ticket's latest run started on. */
const ranOn = (sim: Sim, id: string) =>
  (sim.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC LIMIT 1").get(id) as { route: string } | undefined)
    ?.route;

/** The worker's agent hands back (`radar done`) and exits; the worker runs Radar's checks and the gate. */
async function handBack(sim: Sim, id: string, handoff: string) {
  const epoch = sim.get(id).claim_epoch;
  const slot = slotOfTicket(sim.db, id);
  assert.ok(slot);
  event(sim.db, `agent:worker-${id}`, "handback_pending", id, { epoch, handoff });
  const api = new LocalWorkerApi({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log }, id, epoch);
  const end = {
    code: 0,
    why: "",
    harnessError: "",
    stopped: null,
    lastWords: "",
    steps: [],
    usage: NO_USAGE,
    model: null,
    ms: 1_800_000,
    cwd: slot.path,
  };
  const { quick } = await api.ended(end);
  await api.finish({ ...end, quick });
}

// 2026-12-03, three code tickets pinned to a local model on a worker machine. The first ignored the scope the lead
// set and invented a schema key; three review rounds and a step-back on frontier reviewers, then a frontier model
// finished it in a new ticket. The second committed on another PR's branch and was rejected in review. The third ran
// over an hour without a hand-back, then built an overbuilt shared parser for a two-line fix. More frontier tokens
// went into reviewing and rescuing the three than a frontier model would have spent doing them.
export default {
  id: "small-model-rounds",
  incident:
    "2026-12-03: three code tickets on a local model cost ~6M frontier tokens in review rounds and rescue, more than doing them on a frontier model: out of scope, an invented key, commits on another PR's branch, an overbuilt fix.",
  start: {
    start: "2026-12-03T16:00:00Z",
    maxWorkers: 1,
    routes: { "*": ["claude/subscription/opus"] },
    catalog: { models: { [BOX]: { enabled: true } } },
  },
  async run(sim) {
    // The box is a model on a server the person runs, so Radar treats it as small without a tag.
    sim.c.cfg.catalog = { ...sim.c.cfg.catalog, models: { [BOX]: { enabled: true, tags: ["small"] } } };
    const t = sim.ticket("Loan renewals: gate the renew actions on the new permission");
    patchTicket(sim.db, "human:lead", t.id, {
      model: BOX,
      brief: "Gate the renew actions on loan.renew. Scope: the renew actions only; not the hold actions.",
    });

    // 1. It doesn't start on the box unplanned: a frontier model plans it first, read-only.
    assert.deepEqual(await sim.tick(), []);
    const plan = blockersOf(sim.db, t.id).find((b) => b.role === "planner");
    assert.ok(plan, "a plan blocks it");
    assert.deepEqual(await sim.tick(), [plan.id]);
    assert.equal(ranOn(sim, plan.id), "claude/subscription/opus");
    finish(
      { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log },
      `agent:worker-${plan.id}`,
      plan.id,
      sim.get(plan.id).claim_epoch,
      "done",
      {
        handoff:
          "Files: loans.ts\nLines: 6\n\nChange: in loans.ts, guard renewActions() with can('loan.renew').\nOut of scope: hold actions.\nFacts: the permission key is loan.renew (permissions.ts:12).",
      },
    );

    // 2. Now it runs on the box, with the plan in its prompt.
    assert.deepEqual(await sim.tick(), [t.id]);
    assert.equal(ranOn(sim, t.id), BOX);
    const slot = slotOfTicket(sim.db, t.id);
    assert.ok(slot);
    const branch = sim.get(t.id).branch as string;

    // 3. The second ticket's mistake: it commits on someone else's branch. Sent back by code; no reviewer is asked.
    let reviews = 0;
    const real = gateReviewers.make;
    gateReviewers.make = () => ({
      review: () => {
        reviews++;
        return [
          {
            source: "claude/subscription/sonnet",
            findings: [
              {
                file: "loans.ts",
                line: 1,
                kind: "correctness",
                severity: "important",
                summary: "reads loans.renewable, a key that doesn't exist",
                failure_scenario: "every renew action is denied",
              },
            ],
          },
        ];
      },
      verify: () => ({ verdict: "confirmed", reason: "permissions.ts defines loan.renew only" }),
    });
    try {
      g(slot.path, "switch", "-qc", "other-pr-branch");
      writeFileSync(join(slot.path, "loans.ts"), "export const renewActions = () => can('loans.renewable');\n");
      g(slot.path, "add", ".");
      g(slot.path, "commit", "-qm", "gate renew actions");
      await handBack(sim, t.id, "Gated the renew actions.");
      assert.equal(sim.get(t.id).status, "todo");
      assert.match(sim.get(t.id).handoff ?? "", /failed Radar's checks[\s\S]*not this ticket's branch/);
      assert.equal(reviews, 0, "nothing went to a reviewer");
      assert.equal(sim.count("gate"), 0);

      // 4. Back on the box, on its own branch now; the first ticket's invented key is blocked in review: one blocked review
      //    is the box's last, and the round goes to a frontier model instead of a second and third on the box.
      assert.deepEqual(await sim.tick(), [t.id]);
      assert.equal(ranOn(sim, t.id), BOX);
      const slot2 = slotOfTicket(sim.db, t.id);
      assert.ok(slot2);
      g(slot2.path, "switch", "-q", branch);
      writeFileSync(join(slot2.path, "loans.ts"), "export const renewActions = () => can('loans.renewable');\n");
      g(slot2.path, "add", ".");
      g(slot2.path, "commit", "-qm", "gate renew actions");
      await handBack(sim, t.id, "Gated the renew actions.");
    } finally {
      gateReviewers.make = real;
    }
    assert.equal(reviews, 1);
    const after = sim.get(t.id);
    assert.equal(after.status, "todo");
    assert.ok(after.labels.includes("escalated"), "moved off small models");
    assert.equal(after.model, null, "the pin to the box is gone");
    assert.match(after.handoff ?? "", /Review round 1[\s\S]*Moved to a frontier model/);
    assert.deepEqual(await sim.tick(), [t.id]);
    assert.equal(ranOn(sim, t.id), "claude/subscription/opus", "the round runs on a frontier model");
    assert.equal(sim.count("escalated"), 1);
  },
} satisfies Incident;
