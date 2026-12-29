import assert from "node:assert/strict";
import type { Thread } from "../../src/forge/forge.ts";
import { getPr, prStatus } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

const KEY = "acme/app#130";
const at = "2026-12-22T09:00:00Z";
const review = { id: "R1", author: "alice", state: "CHANGES_REQUESTED", body: "Two cases are missing.", at, commit: "h1", trusted: true };
const thread = (answer?: string): Thread => ({
  id: "T1",
  path: "src/import.ts",
  line: 10,
  isResolved: false,
  isOutdated: false,
  comments: [
    { id: "c1", author: "alice", body: "Blank rows are dropped here. Is that right?", url: "", at, trusted: true },
    ...(answer ? [{ id: "c2", author: "me", body: answer, url: "", at, trusted: true }] : []),
  ],
});

export default {
  id: "asked-round-waits",
  incident:
    "2026-12-22: a PR round's worker replied on the review thread that it was checking, asked its lead what to do, and stopped. " +
    "The follower queued another round over the open question, which had nothing to go on and ended blocked. The answer then restarted " +
    "nothing, and the reviewer was asked to look again at a PR that hadn't changed.",
  start: { start: at },
  async run(sim) {
    const read = (threads: Thread[], o: { lint?: "pass" | "fail"; head?: string; minute: number }) => {
      sim.advance("10m");
      sim.pr(130, {
        headSha: o.head ?? "h1",
        reviewDecision: "CHANGES_REQUESTED",
        reviews: [review],
        threads,
        checks: [{ name: "lint", state: o.lint ?? "pass", url: null }],
        reviewRequested: sim.gh.prs.get(KEY)?.reviewRequested ?? [],
        updatedAt: `2026-12-22T09:${o.minute}:00Z`,
      });
      sim.sync();
    };
    read([thread()], { minute: 10 });
    const id = sim.prTicket(130) as string;
    assert.ok(sim.queued(id), "a round on the review");
    sim.start(id);

    // Its worker answers the thread with a promise, and asks.
    const ask = sim.ask(id, "Blank rows are dropped on purpose today. Keep that, or import them as empty records?");
    const waits = (why: string) => {
      assert.equal(sim.get(id).status, "review", why);
      assert.equal(sim.get(id).outcome, "asked", why);
      assert.deepEqual(sim.gh.requested, [], "the reviewer isn't asked to look again");
      assert.equal(sim.stepBacks().length, 0);
    };
    // Before the next read, on the read the round started from.
    await sim.tick();
    waits("no round over an open question");
    read([thread("Checking what the importer should do here.")], { minute: 20 });
    await sim.tick();
    waits("the thread is answered, and nothing changed");
    assert.match(prStatus(getPr(sim.db, KEY) as never)?.waiting ?? "", /waiting on the answer to/);
    // Even something new for a round waits for the answer.
    read([thread("Checking what the importer should do here.")], { minute: 30, lint: "fail" });
    await sim.tick();
    waits("a check failing meanwhile");

    sim.answer(ask.id, "Import them as empty records.");
    assert.ok(sim.queued(id), "the answer starts it again");
    assert.match(sim.get(id).handoff ?? "", /Import them as empty records/);
  },
} satisfies Incident;
