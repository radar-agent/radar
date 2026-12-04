import assert from "node:assert/strict";
import { createStream, streamOf } from "../../src/tasks/streams.ts";
import { createTicket, getTicket, type Ticket } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const TRUNK = "radar/catalog--trunk";

// A ticket on the catalog trunk is in the catalog stream with no label; so is the shepherd round on the trunk's PR (#113),
// which the conductor files with no epic or label (queueRound) and would otherwise land in General.
export default {
  id: "streams-trunk-and-rounds",
  incident:
    "2026-12-01: rounds on #113, the catalog trunk's PR, were filed with no epic or label, so a stream matched by labels alone would have run them in General, behind everything else.",
  start: { start: "2026-12-01T17:00:00Z", poolSize: 3, maxWorkers: 2 },
  async run(sim) {
    g(sim.w.clone, "branch", TRUNK);
    createStream(sim.db, "human:sim", 2, "catalog", { match: { bases: [TRUNK] }, reserve: 1, checkouts: { clone: 1 } });
    const busy = sim.ticket("Loans: renewals").id;
    const queued = sim.ticket("Loans: due dates").id;
    assert.deepEqual(await sim.tick(), [busy], "General has one worker (two, one reserved)");

    const step = createTicket(sim.db, "agent:lead", { title: "Catalog step 4", repo: "clone", base: TRUNK });
    assert.deepEqual(streamOf(sim.db, step), { stream: "catalog", from: `base ${TRUNK}` }, "on the trunk: no label needed");
    assert.deepEqual(await sim.tick(), [step.id], "it starts on the catalog's reserve while General's ticket waits");
    assert.equal(sim.get(queued).status, "todo");
    sim.end(step.id, { done: true });

    // The trunk's PR fails a check: the conductor files a shepherd round for it.
    sim.pr(113, { headRef: TRUNK, baseRef: "main", checks: [{ name: "e2e", state: "fail", url: null }] });
    sim.sync();
    const round = sim.prTicket(113) as string;
    assert.ok(round, "a round was filed");
    assert.deepEqual(streamOf(sim.db, getTicket(sim.db, round) as Ticket).stream, "catalog", "the PR's round is the catalog's");
    assert.deepEqual(await sim.tick(), [round], "and runs on the catalog's reserve, not behind General's queue");
    assert.equal(sim.get(queued).status, "todo");
  },
} satisfies Incident;
