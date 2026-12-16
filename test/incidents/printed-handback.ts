import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import { writeDraft } from "../../src/tasks/pr-draft.ts";
import { eventsOf } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

/** The ticket's hand-back-from-reply events, oldest first. */
const fromReply = (sim: Sim, id: string) =>
  eventsOf(sim.db, id, 100)
    .reverse()
    .filter((e) => e.kind === "handback_from_reply")
    .map((e) => JSON.parse(e.payload) as { applied: boolean; why?: string; command?: string });

let edits = 0;
/** A worker that commits a change in its checkout and writes its PR draft, as a coder does before handing back. */
function commits(sim: Sim, id: string, file: string) {
  const slot = slotOfTicket(sim.db, id);
  assert.ok(slot, "it runs in a checkout");
  writeFileSync(join(slot.path, file), `export const retries = ${++edits}; // ${id}\n`);
  g(slot.path, "add", ".");
  g(slot.path, "commit", "-qm", "fix(fetch): retry a failed request three times");
  writeDraft(sim.w.home, id, "# Retry failed fetches\n\nRetries a failed request three times before giving up.\n");
  return slot;
}

// A worker that writes its `radar done` in its final message instead of running it has handed back all the same: Radar
// applies that one command, checks and review gate included, and parks the ticket (saying why) when it can't.
export default {
  id: "printed-handback",
  incident:
    '2026-12-15: a worker on a local model ended its run with its `radar done … --handoff "…"` written in its final message instead of run; Radar saw no hand-back and parked the ticket for the person, and its finished change waited unreviewed.',
  start: { start: "2026-12-15T10:00:00Z", maxWorkers: 1 },
  async run(sim) {
    let reviews = 0;
    const real = gateReviewers.make;
    gateReviewers.make = () => ({
      review: () => {
        reviews++;
        return [
          {
            source: "claude/subscription/opus",
            findings: [
              {
                file: "fetch.ts",
                line: 1,
                kind: "correctness",
                severity: "important",
                summary: "retries a request that isn't idempotent",
                failure_scenario: "a POST is sent three times",
              },
            ],
          },
        ];
      },
      verify: () => ({ verdict: "confirmed", reason: "the helper retries every method" }),
    });
    try {
      // 1. The incident: one well-formed `radar done` for its own ticket, in a code block, with a handoff over two lines.
      const a = sim.ticket("Retry failed fetches");
      assert.deepEqual(await sim.tick(), [a.id]);
      commits(sim, a.id, "fetch.ts");
      await sim.exits(a.id, {
        reply: [
          "The fix is in and the tests pass. To finish, run:",
          "",
          "```bash",
          `radar done ${a.id} --handoff "Added retries to the fetch helper.`,
          `Tests pass; nothing left."`,
          "```",
        ].join("\n"),
      });
      assert.deepEqual(
        fromReply(sim, a.id).map((e) => e.applied),
        [true],
        "applied, and marked as applied from the reply",
      );
      assert.equal(sim.count("gate"), 1, "the review gate ran, as after any hand-back");
      assert.equal(reviews, 1);
      const afterA = sim.get(a.id);
      assert.equal(afterA.status, "todo", "back as a round with the blocking finding");
      assert.match(afterA.handoff ?? "", /^Added retries to the fetch helper\.\nTests pass; nothing left\./, "its own handoff, whole");
      assert.match(afterA.handoff ?? "", /isn't idempotent/);
      assert.equal(afterA.attempts, 0, "no attempt spent");

      // 2. A `radar done` for another ticket: nothing is applied, and the parked ticket says why.
      const b = sim.ticket("Retry failed uploads");
      assert.deepEqual(await sim.tick(), [a.id], "the round on the first goes first");
      commits(sim, a.id, "fetch.ts");
      await sim.exits(a.id, { reply: "Only GET retries now." });
      assert.equal(sim.get(a.id).status, "review", "no hand-back in that reply: parked, as before");
      assert.deepEqual(await sim.tick(), [b.id]);
      commits(sim, b.id, "upload.ts");
      await sim.exits(b.id, { reply: `Done.\n\nradar done ${a.id} --handoff "Retried uploads."` });
      const afterB = sim.get(b.id);
      assert.equal(afterB.status, "review", "parked for a look, as before");
      assert.equal(sim.count("gate"), 1, "nothing reviewed");
      assert.match(afterB.handoff ?? "", new RegExp(`Radar didn't apply it: it's for ${a.id}, not ${b.id}`));
      assert.deepEqual(
        fromReply(sim, b.id).map((e) => e.applied),
        [false],
      );

      // 3. One that parses but isn't ready (uncommitted work): refused by the same checks `radar done` makes, and parked.
      const c = sim.ticket("Retry failed deletes");
      assert.deepEqual(await sim.tick(), [c.id]);
      const slot = commits(sim, c.id, "delete.ts");
      writeFileSync(join(slot.path, "scratch.ts"), "// notes\n");
      await sim.exits(c.id, { reply: `radar done ${c.id} --handoff "Retried deletes."` });
      const afterC = sim.get(c.id);
      assert.equal(afterC.status, "review");
      assert.match(afterC.handoff ?? "", /Radar didn't apply it: not ready to hand back: there are uncommitted changes/);
      assert.equal(sim.count("gate"), 1);
    } finally {
      gateReviewers.make = real;
    }
  },
} satisfies Incident;
