import assert from "node:assert/strict";
import { finishRun, recordExit } from "../../src/conductor/worker.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import type { Incident, Sim } from "../sim.ts";

/** The agent of `id`'s run `epoch` exits on its own, as its worker reports it: the hub's settling of the run. */
function agentExits(sim: Sim, id: string, epoch: number) {
  recordExit(sim.wc, id, { code: 0, ms: 250_000, usd: 2, why: "" });
  finishRun(sim.wc, id, epoch, {
    code: 0,
    why: "",
    harnessError: "",
    stopped: null,
    lastWords: "",
    steps: [],
    usage: NO_USAGE,
    model: null,
    ms: 250_000,
    cwd: null,
    quick: false,
  });
}

const pane = (sim: Sim, id: string) =>
  sim.db.prepare("SELECT tab_closed FROM workers WHERE ticket = ? ORDER BY epoch DESC LIMIT 1").get(id) as { tab_closed: number };

export default {
  id: "asked-checkout-held",
  incident:
    "2026-12-15: three of a repo's four checkouts stayed leased to tickets whose runs had stopped to ask, one for two days: the release at the agent's exit keyed on the ticket's `asked` outcome, which an answer (or any move off review) clears first, and a pane the sweep closed under its agent never reached that release at all. A restart freed none of them, `radar pool repair` couldn't, and the repo ran one ticket at a time.",
  start: { start: "2026-12-15T14:00:00Z", poolSize: 3 },
  async run(sim) {
    const a = sim.ticket("Survey the export screens").id;
    const b = sim.ticket("Rename the report column").id;
    assert.deepEqual((await sim.tick()).sort(), [a, b].sort());

    // a's worker asks about its own ticket: the ticket waits in review, and the run keeps its checkout while its
    // agent finishes. The person answers six seconds later, before that agent has exited.
    const q = sim.ask(a, "Keep the old column and add the new one beside it?");
    assert.equal(sim.get(a).status, "review");
    sim.advance("6s");
    sim.answer(q.id, "Keep both, the new one last.");
    assert.equal(sim.get(a).status, "todo", "the answer puts it back on the queue");

    // The pool has a free checkout, but a's is still its last run's: a waits rather than start a second agent there.
    assert.deepEqual(await sim.tick(), [], "nothing starts in a checkout another agent is still in");
    assert.ok(slotOfTicket(sim.db, a), "the checkout is kept while the agent runs");

    // The agent exits 21 seconds later: the checkout goes back, though the answer cleared the `asked` outcome.
    sim.advance("21s");
    agentExits(sim, a, 1);
    assert.equal(slotOfTicket(sim.db, a), null, "its exit gives the checkout back");
    assert.deepEqual(await sim.tick(), [a], "and the answered ticket runs again");

    // b's worker asks and nobody answers yet. Its agent works on past the hand-back, and the sweep closes its pane
    // after the grace: the agent is gone without an exit Radar heard, so the release at its exit never runs.
    sim.ask(b, "Should the column keep its old name in exported files?");
    await sim.run("3m", "30s");
    assert.equal(pane(sim, b).tab_closed, 1, "the sweep closed the pane under the agent");
    assert.equal(slotOfTicket(sim.db, b), null, "the conductor gave the checkout back on its own");
    assert.equal(sim.get(b).status, "review", "and the ticket still waits on its answer");

    // A third ticket starts in the checkout b held.
    const c = sim.ticket("Add the column to the printed report").id;
    assert.deepEqual(await sim.tick(), [c], "the freed checkout runs the next ticket");
  },
} satisfies Incident;
