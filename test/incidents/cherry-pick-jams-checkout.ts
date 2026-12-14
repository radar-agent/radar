import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { opsInProgress } from "../../src/pool/git.ts";
import { slotOfTicket, slotsOf } from "../../src/pool/pool.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

export default {
  id: "cherry-pick-jams-checkout",
  incident:
    "2026-12-13: a worker carrying UI changes onto a branch cherry-picked several commits, hit a conflict and exited mid-pick. Release committed the conflict as WIP, which left the pick's sequencer behind; every switch in that checkout then failed ('cannot switch branch while cherry-picking'), repair called it clean, and 23 tickets handed it each spent their attempts and parked.",
  start: { start: "2026-12-13T18:00:00Z", poolSize: 1, maxWorkers: 1 },
  async run(sim) {
    // Three commits to carry, the first of which conflicts with the ticket's branch.
    const repo = sim.w.clone;
    g(repo, "switch", "-q", "-c", "carry");
    const carried: [string, string][] = [
      ["README.md", "carried\n"],
      ["a.txt", "a\n"],
      ["b.txt", "b\n"],
    ];
    for (const [file, text] of carried) {
      writeFileSync(join(repo, file), text);
      g(repo, "add", "-A");
      g(repo, "commit", "-qm", `carry ${file}`);
    }
    g(repo, "switch", "-q", "main");

    const carry = sim.ticket("UI: carry three reviewed changes").id;
    assert.deepEqual(await sim.tick(), [carry]);
    const slot = slotOfTicket(sim.db, carry)?.path as string;
    writeFileSync(join(slot, "README.md"), "the branch's own\n");
    g(slot, "commit", "-qam", "the branch's own README");
    const mine = g(slot, "rev-parse", "HEAD");
    assert.throws(() => g(slot, "cherry-pick", "main..carry"), "the first pick conflicts");
    sim.end(carry, { exit: 1, why: "stopped on a cherry-pick conflict" });

    assert.equal(g(slot, "rev-parse", sim.get(carry).branch as string), mine, "no WIP commit of conflict markers on the ticket's branch");
    assert.equal(sim.count("slot_salvaged"), 1, "the run's files are kept on a salvage ref");
    const [s] = slotsOf(sim.db, "clone");
    assert.equal(s?.state, "free");
    assert.deepEqual(opsInProgress(slot), [], "the cherry-pick is ended");

    // The checkout goes on: the ticket's retry, then the next tickets, each start in it and no lease fails.
    const next = ["UI: numbers follow the user's language", "UI: an info icon beside its title"].map((t) => sim.ticket(t).id);
    for (const id of [carry, ...next]) {
      sim.advance("10m");
      assert.deepEqual(await sim.tick(), [id], `${id} starts in the checkout`);
      sim.end(id, { done: true });
    }
    const failed = sim.db.prepare("SELECT payload FROM events WHERE kind = 'released' AND payload LIKE '%lease:%'").all() as {
      payload: string;
    }[];
    assert.deepEqual(failed, [], "no lease failed");
  },
} satisfies Incident;
