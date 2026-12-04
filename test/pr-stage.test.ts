// Where a PR stands, for the PRs page's tabs: ready to merge, approved but blocked, waiting on feedback, needing a
// reviewer, and everything else. Read from the stored snapshot, so it's the same for every forge.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrSnap, Thread } from "../src/forge/forge.ts";
import { prStage } from "../src/prs/prs.ts";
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
  assert.equal(prStage({ ...pr({ checks: [] }), rollup: "FAILURE", moreChecks: true }), "other", "a failure past the first 50 checks");
});
