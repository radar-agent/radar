import assert from "node:assert/strict";
import type { PrSnap, Review, Thread } from "../../src/forge/forge.ts";
import { answerAsk, listAsks } from "../../src/inbox/asks.ts";
import { getPr, type PrRow, prStates, prStatus } from "../../src/prs/prs.ts";
import type { Incident, Sim } from "../sim.ts";

const KEY = "acme/app#120";
const review = (id: string, state: string, commit: string, body: string): Review => ({
  id,
  author: "alice",
  state,
  body,
  at: "2026-12-08T09:00:00Z",
  commit,
  trusted: true,
});
const asked = review("R1", "CHANGES_REQUESTED", "h1", "Errors from the parser are swallowed: surface them to the caller.");
const thread = (answered: boolean): Thread => ({
  id: "T1",
  path: "src/parse.ts",
  line: 10,
  isResolved: false,
  isOutdated: false,
  comments: [
    { id: "c1", author: "alice", body: "This catch hides the error.", url: "", at: "2026-12-08T09:00:00Z", trusted: true },
    ...(answered
      ? [{ id: "c2", author: "me", body: "Rethrown as a ParseError with the line number, with a test.", url: "", at: "", trusted: true }]
      : []),
  ],
});
const lint = (state: "fail" | "pass") => ({ name: "lint", state, url: null });

/** The PR as GitHub has it now: whoever has a review requested stays requested until they review. */
function read(sim: Sim, at: string, o: Partial<PrSnap>) {
  sim.advance("20m");
  sim.pr(120, {
    reviewDecision: "CHANGES_REQUESTED",
    reviews: [asked],
    reviewRequested: sim.gh.prs.get(KEY)?.reviewRequested ?? [],
    updatedAt: `2026-12-08T${at}:00Z`,
    ...o,
  });
}

/** What runs between reads in production: the follower reads; the lead says "try once more" to any escalation about
 *  the PR (as it did); the conductor runs a round the follower queued. */
function followThrough(sim: Sim) {
  sim.sync();
  for (const a of listAsks(sim.db, { status: "open" }).filter((x) => x.context.some((r) => r.startsWith(`pr-escalation:${KEY}|`)))) {
    answerAsk(sim.db, "agent:lead", a.id, { choice: 0 });
    sim.sync();
  }
  const t = sim.prTicket(120);
  if (t && sim.get(t).status === "todo") {
    sim.work(t);
    return true;
  }
  return false;
}

export default {
  id: "stale-review-rerequest",
  incident:
    "2026-12: three PRs in a week stalled with every fix in: a reviewer's 'changes requested' review stayed as it was, nothing re-requested their review, " +
    "the follower kept handing the stale review to rounds that had nothing to do, and once the base moved and the PR conflicted it stepped back: " +
    '"3 rounds without converging", on a PR whose only blocker was a person who hadn\'t looked again.',
  start: { start: "2026-12-08T09:00:00Z" },
  async run(sim) {
    // alice requests changes: a summary and one thread. lint fails too.
    sim.pr(120, { headSha: "h1", reviewDecision: "CHANGES_REQUESTED", reviews: [asked], threads: [thread(false)], checks: [lint("fail")] });
    assert.equal(followThrough(sim), true, "round 1: the review, its thread and the check");

    // Round 1 fixed the parser and answered the thread; lint still fails on the new head.
    read(sim, "09:20", { headSha: "h2", threads: [thread(true)], checks: [lint("fail")] });
    assert.equal(followThrough(sim), true, "round 2, for lint");
    const brief2 = sim.get(sim.prTicket(120) as string).brief;
    assert.doesNotMatch(brief2, /review:R1/, "a review a round worked on, every thread answered, isn't handed to another round");

    // Round 2 fixed lint: nothing is left for a round. alice hasn't looked again.
    read(sim, "09:40", { headSha: "h3", threads: [thread(true)], checks: [lint("pass")] });
    assert.equal(followThrough(sim), false, "no round: what's left is alice's to do");
    assert.deepEqual(sim.gh.requested, [{ pr: KEY, logins: ["alice"] }], "alice's review is re-requested, once");
    const note = sim.gh.comments.at(-1)?.body ?? "";
    assert.match(note, /alice/);
    assert.match(note, /src\/parse\.ts:10/, "the comment lists the fixes");
    assert.match(note, /h1/, "and the commits since the review");
    const row = () => getPr(sim.db, KEY) as PrRow;
    assert.equal(prStatus(row())?.settled, true, "waiting only on a person: settled");
    assert.equal(prStatus(row())?.awaits?.on, "rereview");
    assert.ok(prStates(row()).includes("awaiting-rereview"));

    // Hours pass and alice still hasn't looked; reads change nothing.
    for (const at of ["10:00", "10:20", "10:40"]) {
      read(sim, at, { headSha: "h3", threads: [thread(true)], checks: [lint("pass")] });
      assert.equal(followThrough(sim), false, "nothing for a round while the PR waits on alice");
    }

    // The base moves and the PR conflicts: a rebase is something a round can do.
    read(sim, "11:00", { headSha: "h3", threads: [thread(true)], checks: [lint("pass")], mergeable: "CONFLICTING", mergeState: "DIRTY" });
    assert.equal(followThrough(sim), true, "a round rebases it");
    read(sim, "11:20", { headSha: "h4", threads: [thread(true)], checks: [lint("pass")] });
    assert.equal(followThrough(sim), false);

    assert.equal(sim.stepBacks().length, 0, "no step-back on a PR waiting on a person's re-review");
    assert.equal(sim.gh.requested.length, 1, "her review is still requested: no second request");
    assert.equal(prStatus(row())?.awaits?.on, "rereview");

    // alice looks again and approves: ready for the person to merge.
    read(sim, "12:00", {
      headSha: "h4",
      threads: [thread(true)],
      checks: [lint("pass")],
      reviewDecision: "APPROVED",
      reviews: [asked, review("R2", "APPROVED", "h4", "")],
      reviewRequested: [],
    });
    followThrough(sim);
    assert.match(prStatus(row())?.waiting ?? "", /ready for you to merge/);
    assert.equal(prStatus(row())?.awaits, undefined);
  },
} satisfies Incident;
