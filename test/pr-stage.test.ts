// Where a PR stands, for the PRs page's tabs: ready to merge, approved but blocked, waiting on feedback, needing a
// reviewer, and everything else. Read from the stored snapshot, so it's the same for every forge.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrSnap, Thread } from "../src/forge/forge.ts";
import { canMerge, optionalFailing, prStage } from "../src/prs/prs.ts";
import { snap } from "./fakes.ts";

const pr = (o: Partial<PrSnap>) => snap(1, o);
const thread = (o: Partial<Thread> & { author?: string; trusted?: boolean } = {}): Thread => ({
  id: "T1",
  path: "src/a.ts",
  line: 4,
  isResolved: false,
  isOutdated: false,
  comments: [{ id: "C1", author: o.author ?? "coderabbitai[bot]", body: "Null check", url: "", at: "", trusted: o.trusted ?? true }],
  ...o,
});
const failing = [{ name: "lint", state: "fail" as const, url: null }];
const review = (author: string, state: string) => ({ id: `R-${author}-${state}`, author, state, body: "", at: "", commit: null });

test("approved, green, mergeable and nothing open: ready to merge", () => {
  assert.equal(prStage(pr({ reviewDecision: "APPROVED" })), "ready");
});

test("approved but failing, conflicting or behind: approved, blocked", () => {
  assert.equal(prStage(pr({ reviewDecision: "APPROVED", checks: failing })), "approved_blocked");
  assert.equal(prStage(pr({ reviewDecision: "APPROVED", mergeable: "CONFLICTING", mergeState: "DIRTY" })), "approved_blocked");
  assert.equal(prStage(pr({ reviewDecision: "APPROVED", mergeState: "BEHIND" })), "approved_blocked");
  assert.equal(
    prStage(pr({ reviewDecision: "APPROVED", checks: failing, threads: [thread()] })),
    "approved_blocked",
    "the approval is the stronger signal: what's left is CI or a rebase",
  );
});

test("changes requested or an unresolved thread (a bot's too): feedback", () => {
  assert.equal(prStage(pr({ reviewDecision: "CHANGES_REQUESTED" })), "feedback");
  assert.equal(prStage(pr({ threads: [thread()] })), "feedback", "a bot's open thread");
  assert.equal(prStage(pr({ threads: [thread()], checks: failing })), "feedback", "feedback first, whatever CI says");
  assert.equal(prStage(pr({ reviewDecision: "APPROVED", threads: [thread()] })), "feedback", "approved, but a thread is still open");
  assert.equal(
    prStage(pr({ reviews: [review("ana", "CHANGES_REQUESTED"), review("ana", "COMMENTED")] })),
    "feedback",
    "a comment afterwards doesn't take back the request",
  );
});

test("threads that don't count: resolved, outdated, or opened by an outside account", () => {
  for (const t of [thread({ isResolved: true }), thread({ isOutdated: true }), thread({ author: "stranger", trusted: false })])
    assert.equal(prStage(pr({ threads: [t] })), "needs_review");
  assert.equal(prStage(pr({ reviews: [review("ana", "CHANGES_REQUESTED"), review("ana", "APPROVED")] })), "needs_review");
});

test("green, mergeable, nothing open and no approval: needs a reviewer", () => {
  assert.equal(prStage(pr({})), "needs_review");
  assert.equal(prStage(pr({ reviewDecision: "REVIEW_REQUIRED" })), "needs_review");
});

test("everything else: failing or conflicting without approval, a draft, checks running, mergeability unknown", () => {
  assert.equal(prStage(pr({ checks: failing })), "other");
  assert.equal(prStage(pr({ mergeable: "CONFLICTING", mergeState: "DIRTY" })), "other");
  assert.equal(prStage(pr({ isDraft: true, reviewDecision: "APPROVED" })), "other");
  assert.equal(prStage(pr({ checks: [{ name: "test", state: "pending", url: null }] })), "other");
  assert.equal(prStage(pr({ mergeable: "UNKNOWN", mergeState: "UNKNOWN" })), "other");
  assert.equal(prStage({ ...pr({ checks: [] }), rollup: "FAILURE", moreChecks: true }), "other", "a failure past the first 100 checks");
});

test("a red or running check its base doesn't require doesn't hold up the merge; a required one does", () => {
  const check = (name: string, state: "pass" | "fail" | "pending", required?: boolean) => ({
    name,
    state,
    url: null,
    ...(required === undefined ? {} : { required }),
  });
  const approved = { reviewDecision: "APPROVED", mergeState: "UNSTABLE" };
  const optional = pr({
    ...approved,
    checks: [check("ci", "pass", true), check("preview", "fail", false), check("bench", "pending", false)],
  });
  assert.equal(prStage(optional), "ready");
  assert.deepEqual(optionalFailing(optional), ["preview"]);
  assert.equal(prStage({ ...optional, reviewDecision: "REVIEW_REQUIRED", mergeState: "BLOCKED" }), "needs_review");
  assert.equal(prStage({ ...optional, rollup: "FAILURE", moreChecks: true, checks: [check("ci", "pass", true)] }), "ready");
  assert.equal(prStage(pr({ ...approved, mergeState: "BLOCKED", checks: [check("ci", "fail", true)] })), "approved_blocked");
  assert.equal(prStage(pr({ ...approved, mergeState: "BLOCKED", checks: [check("ci", "pending", true)] })), "other");
  // A base that requires no check: GitHub would merge it red, and Radar doesn't call that ready.
  assert.equal(prStage(pr({ ...approved, checks: [check("ci", "fail", false)] })), "approved_blocked");
  assert.deepEqual(optionalFailing(pr({ ...approved, checks: [check("ci", "fail", false)] })), []);
});

test("approved and green, but the forge blocks the merge (a required check that never reported): blocked, not ready", () => {
  const blocked = pr({ reviewDecision: "APPROVED", mergeState: "BLOCKED" });
  assert.equal(prStage(blocked), "approved_blocked");
  assert.equal(canMerge(blocked), false);
  assert.equal(prStage({ ...blocked, threads: [thread()] }), "feedback", "the open thread may be what blocks it");
});

test("an approved PR with an open thread is feedback, and the forge would still merge it", () => {
  const open = pr({ reviewDecision: "APPROVED", threads: [thread()] });
  assert.equal(prStage(open), "feedback");
  assert.equal(canMerge(open), true);
  assert.equal(
    canMerge(pr({ reviewDecision: "APPROVED", mergeable: "UNKNOWN", mergeState: "UNKNOWN" })),
    false,
    "after a push to the base",
  );
  assert.equal(canMerge(pr({ reviewDecision: "APPROVED", mergeable: "CONFLICTING", mergeState: "DIRTY" })), false);
});
