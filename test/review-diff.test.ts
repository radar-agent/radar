// A review whose inline comment is on a line outside the PR's diff: GitHub refuses the whole review ("Line could not
// be resolved"). Seen posting a drafted review from the inbox: one of three comments was six lines past the file's last
// hunk, and the person's "Post it as written" did nothing but log an error.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { commentableLines, fitToDiff } from "../src/forge/forge.ts";
import { GhCli } from "../src/forge/github/github.ts";
import { answerAsk, getAsk, listAsks } from "../src/inbox/asks.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { addRepo } from "../src/pool/pool.ts";
import { getPr, submitReview, syncPrs } from "../src/prs/prs.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { type World, world } from "./helpers.ts";

// The shape of the real PR's diff: the guard file's last hunk ends at line 330, the service's first covers 1–61.
const DIFF = `diff --git a/src/guard.ts b/src/guard.ts
index 1..2 100644
--- a/src/guard.ts
+++ b/src/guard.ts
@@ -4,7 +4,8 @@ import x
 a
+b
@@ -248,70 +249,82 @@ export function guard() {
 c
diff --git a/src/item.service.ts b/src/item.service.ts
--- a/src/item.service.ts
+++ b/src/item.service.ts
@@ -1,50 +1,61 @@
+d
diff --git a/src/gone.ts b/src/gone.ts
--- a/src/gone.ts
+++ /dev/null
@@ -1,3 +0,0 @@
-e
`;

const REVIEW = {
  event: "APPROVE" as const,
  body: "Looks right.",
  comments: [
    { path: "src/guard.ts", line: 257, body: "Nice guard." },
    { path: "src/item.service.ts", line: 36, body: "Is this cached?" },
    { path: "src/guard.ts", line: 336, body: "This throws past the end.\nWorth a test." },
  ],
};

test("the lines a diff lets a review comment on: each hunk's new side, per file; a deleted file has none", () => {
  const l = commentableLines(DIFF);
  assert.deepEqual(l.get("src/guard.ts"), [
    [4, 11],
    [249, 330],
  ]);
  assert.deepEqual(l.get("src/item.service.ts"), [[1, 61]]);
  assert.equal(l.has("src/gone.ts"), false);
});

test("a comment outside the diff moves into the review's body, by file and line; the rest stay inline", () => {
  const r = fitToDiff(REVIEW, DIFF);
  assert.deepEqual(
    r.comments.map((c) => `${c.path}:${c.line}`),
    ["src/guard.ts:257", "src/item.service.ts:36"],
  );
  assert.match(
    r.body,
    /^Looks right\.\n\nOn lines outside this PR's changes:\n\n- `src\/guard\.ts:336`: This throws past the end\.\n {2}Worth a test\.$/,
  );
  assert.equal(fitToDiff({ ...REVIEW, comments: REVIEW.comments.slice(0, 2) }, DIFF).body, "Looks right.", "all inside: unchanged");
});

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "radar-gh-"))));

/** A stand-in for gh: answers the PR lookup, the diff (or refuses it), and the review mutation (refusing any inline
 *  comment off the diff, as GitHub does). Every call's arguments are logged. */
function fakeGh(o: { diff: boolean }) {
  const bin = join(dir, "gh");
  const log = join(dir, "calls");
  writeFileSync(join(dir, "diff"), DIFF);
  writeFileSync(
    bin,
    `#!/bin/sh
printf '%s\\n---\\n' "$*" >> '${log}'
case "$*" in
  *application/vnd.github.diff*) ${o.diff ? `cat '${join(dir, "diff")}'` : `echo 'HTTP 406: diff too large' >&2; exit 1`} ;;
  *"node(id:"*) echo '{"data":{"node":{"number":2500,"repository":{"nameWithOwner":"acme/app"}}}}' ;;
  *"line: 336"*) echo '{"errors":[{"message":"Line could not be resolved"}]}'; exit 1 ;;
  *addPullRequestReview*) echo '{"data":{"addPullRequestReview":{"pullRequestReview":{"url":"https://github.com/acme/app/pull/2500#pullrequestreview-1"}}}}' ;;
esac
`,
  );
  chmodSync(bin, 0o755);
  return { gh: new GhCli({ bin }), calls: () => readFileSync(log, "utf8").split("\n---\n").filter(Boolean) };
}

test("GitHub gets the review with the off-diff comment in its body, in one mutation", () => {
  const { gh, calls } = fakeGh({ diff: true });
  assert.match(gh.review("PR_1", REVIEW), /pullrequestreview-1/);
  const mutations = calls().filter((c) => c.includes("addPullRequestReview"));
  assert.equal(mutations.length, 1);
  assert.match(mutations[0] ?? "", /line: 257/);
  assert.doesNotMatch(mutations[0] ?? "", /line: 336/);
  assert.match(mutations[0] ?? "", /src\/guard\.ts:336/);
});

test("without the diff, a refused review goes again with every comment in its body", () => {
  const { gh, calls } = fakeGh({ diff: false });
  assert.match(gh.review("PR_1", REVIEW), /pullrequestreview-1/);
  const mutations = calls().filter((c) => c.includes("addPullRequestReview"));
  assert.equal(mutations.length, 2, "tried inline, then all in the body");
  assert.match(mutations[1] ?? "", /threads: \[\]/);
  assert.match(mutations[1] ?? "", /src\/item\.service\.ts:36/);
});

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

test("a review the forge refuses leaves its ask open, to post again", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const gh = new FakeGitHub();
  const c = {
    db: w.db,
    home: w.home,
    cfg: { ...w.cfg, prPowers: "push-reply" as const },
    log: consoleLogger("t", "off"),
    gh,
    slugOf: () => "acme/app",
  };
  gh.asked = [snap(9, { author: "sam", headRef: "sam/thing" })];
  syncPrs(c);
  submitReview(c, "agent:worker-x", getPr(w.db, "acme/app#9") as never, REVIEW);
  const ask = listAsks(w.db, { status: "open" }).find((a) => a.context.includes("review-draft:acme/app#9"));
  assert.ok(ask);
  const posted = gh.review.bind(gh);
  gh.review = () => {
    throw new Error("GitHub: Line could not be resolved");
  };
  assert.throws(() => answerAsk(w.db, "human:t", ask.id, { choice: 0 }, { gh }), /could not be resolved/);
  assert.equal(getAsk(w.db, ask.id)?.status, "open");
  gh.review = posted;
  answerAsk(w.db, "human:t", ask.id, { choice: 0 }, { gh });
  assert.equal(getAsk(w.db, ask.id)?.status, "answered");
  assert.equal(gh.calls.review, 1);
});
