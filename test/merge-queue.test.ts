// A merge queue's removal of a PR is a finding: GitHub's read of it (the removal, and its merge group's failing
// checks), what it makes of the PR, and the same removal coming back after rounds on it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { PrSnap, QueueRemoval } from "../src/forge/forge.ts";
import { detailQuery, GhCli, GitHubError, groupChecksOf, queueReason, removalOf } from "../src/forge/github/github.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setClock } from "../src/lib/time.ts";
import { addRepo } from "../src/pool/pool.ts";
import { actionable, triggerOf } from "../src/prs/findings.ts";
import { canMerge, getPr, prStage, prStates, prStatus, syncPrs, workItems } from "../src/prs/prs.ts";
import { claim, release } from "../src/tasks/tickets.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { type World, world } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: GitHub's JSON
type Node = Record<string, any>;

const lockfile = {
  name: "lockfile",
  state: "fail" as const,
  url: "https://github.com/acme/app/actions/runs/9/job/1",
  summary: "out of date",
};
const removal = (o: Partial<QueueRemoval> = {}): QueueRemoval => ({
  at: "2026-12-18T09:12:00Z",
  reason: "failed_checks",
  head: "aaa111",
  checks: [lockfile, { name: "test", state: "pass", url: null }],
  ...o,
});
const approved = (o: Partial<PrSnap> = {}) => snap(1, { reviewDecision: "APPROVED", changedFiles: 2, ...o });

// ------------------------------------------------------------------------------------------------- GitHub's read
const pr = (o: Node = {}): Node => ({
  id: "PR_1",
  number: 1,
  url: "https://github.com/acme/app/pull/1",
  title: "Change 1",
  state: "OPEN",
  isDraft: false,
  updatedAt: "2026-12-18T09:12:00Z",
  author: { login: "me" },
  headRefName: "radar/rd-1",
  headRefOid: "aaa111",
  headRepositoryOwner: { login: "acme" },
  baseRefName: "main",
  reviewDecision: "APPROVED",
  repository: { name: "app", owner: { login: "acme" } },
  commits: {
    nodes: [{ commit: { committedDate: "2026-12-18T08:00:00Z", statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [] } } } }],
  },
  queueEvents: { nodes: [{ __typename: "RemovedFromMergeQueueEvent", createdAt: "2026-12-18T09:12:00Z", reason: "FAILED_CHECKS" }] },
  ...o,
});

test("GitHub: the queue's latest event taking the PR out, on the head it tested, is a removal; a later head or going back in isn't", () => {
  assert.deepEqual(removalOf(pr()), { at: "2026-12-18T09:12:00Z", reason: "failed_checks", head: "aaa111" });
  const added = { nodes: [{ __typename: "AddedToMergeQueueEvent", createdAt: "2026-12-18T09:20:00Z" }] };
  assert.equal(removalOf(pr({ queueEvents: added })), null, "back in the queue");
  const later = { nodes: [{ commit: { committedDate: "2026-12-18T09:30:00Z" } }] };
  assert.equal(removalOf(pr({ commits: later })), null, "a head committed after the removal is new work");
  assert.equal(removalOf(pr({ queueEvents: { nodes: [] } })), null, "never in the queue");
  assert.equal(queueReason("MERGE_CONFLICT"), "merge_conflict");
  assert.equal(queueReason("failed_checks"), "failed_checks");
  assert.equal(queueReason("CI_TIMEOUT"), "failed_checks");
  assert.equal(queueReason("MANUAL"), "other");
  assert.match(detailQuery([{ owner: "acme", name: "app", number: 1 }]), /REMOVED_FROM_MERGE_QUEUE_EVENT/);
  assert.doesNotMatch(detailQuery([{ owner: "acme", name: "app", number: 1 }], false), /MERGE_QUEUE/);
});

test("GitHub: a merge group's check runs, each failure with what its output says", () => {
  const checks = groupChecksOf([
    {
      name: "lockfile",
      status: "completed",
      conclusion: "failure",
      started_at: "2026-12-18T09:05:00Z",
      html_url: "https://github.com/acme/app/actions/runs/9/job/1",
      output: { title: "Process completed with exit code 1", summary: "pnpm-lock.yaml is not up to date" },
    },
    { name: "test", status: "completed", conclusion: "success", started_at: "2026-12-18T09:05:00Z", html_url: "u", output: {} },
  ]);
  assert.deepEqual(checks, [
    {
      name: "lockfile",
      state: "fail",
      url: "https://github.com/acme/app/actions/runs/9/job/1",
      summary: "Process completed with exit code 1: pnpm-lock.yaml is not up to date",
    },
    { name: "test", state: "pass", url: "u" },
  ]);
});

/** GitHub answering the full read and the merge group's REST reads. `queues: false`: a server without merge queues. */
class Fake extends GhCli {
  rests: string[] = [];
  graphqls = 0;
  private readonly queues2: boolean;
  constructor(queues = true) {
    super({ bin: "gh-not-run" });
    this.queues2 = queues;
  }
  protected override graphql(query: string): Node {
    this.graphqls++;
    if (!this.queues2 && /MERGE_QUEUE/.test(query))
      throw new GitHubError("GitHub: Argument 'itemTypes' on Field 'timelineItems' has an invalid value (ADDED_TO_MERGE_QUEUE_EVENT)");
    return { t0: { pullRequest: this.queues2 ? pr() : pr({ queueEvents: undefined }) } };
  }
  protected override rest(method: string, path: string): Node | null {
    this.rests.push(`${method} ${path}`);
    if (path.includes("/actions/runs"))
      return {
        workflow_runs: [
          { head_branch: "gh-readonly-queue/main/pr-2-bbb", head_sha: "other", created_at: "2026-12-18T09:06:00Z" },
          { head_branch: "gh-readonly-queue/main/pr-1-ccc", head_sha: "group1", created_at: "2026-12-18T09:05:00Z" },
          { head_branch: "gh-readonly-queue/main/pr-1-ddd", head_sha: "after", created_at: "2026-12-18T09:40:00Z" },
        ],
      };
    if (path.includes("/commits/group1/check-runs"))
      return {
        check_runs: [
          { name: "lockfile", status: "completed", conclusion: "failure", html_url: "j1", output: { summary: "lockfile out of date" } },
        ],
      };
    throw new Error(`unexpected ${path}`);
  }
}

test("GitHub: the full read carries the removal with its merge group's failing jobs, read once per removal", () => {
  const gh = new Fake();
  const [p] = gh.details([{ owner: "acme", name: "app", number: 1 }]);
  assert.deepEqual(p?.dequeued, {
    at: "2026-12-18T09:12:00Z",
    reason: "failed_checks",
    head: "aaa111",
    checks: [{ name: "lockfile", state: "fail", url: "j1", summary: "lockfile out of date" }],
  });
  assert.deepEqual(gh.rests, [
    "GET repos/acme/app/actions/runs?event=merge_group&per_page=100",
    "GET repos/acme/app/commits/group1/check-runs?filter=latest&per_page=100",
  ]);
  gh.details([{ owner: "acme", name: "app", number: 1 }]);
  assert.equal(gh.rests.length, 2, "the same removal's jobs aren't read again");
});

test("GitHub: a server without merge queues is read without them", () => {
  const gh = new Fake(false);
  const [p] = gh.details([{ owner: "acme", name: "app", number: 1 }]);
  assert.equal(p?.dequeued, undefined);
  assert.equal(gh.graphqls, 2, "refused once, then asked without the queue's events");
  gh.details([{ owner: "acme", name: "app", number: 1 }]);
  assert.equal(gh.graphqls, 3, "and not asked for them again");
});

// ------------------------------------------------------------------------------------------------- the finding
test("a removal that stands is a finding and keeps the PR from ready; back in the queue, a new head or a removal by hand isn't", () => {
  const p = approved({ dequeued: removal() });
  const [item] = workItems(p, "me");
  assert.equal(item?.kind, "queue");
  assert.equal(item?.fp, "queue:failed_checks:lockfile");
  assert.equal(item?.key, "queue:failed_checks:lockfile@2026-12-18T09:12:00Z");
  assert.match(
    item?.text ?? "",
    /lockfile failed on the merge group \(https:\/\/github.com\/acme\/app\/actions\/runs\/9\/job\/1\): out of date/,
  );
  assert.equal(triggerOf(item as never), "checks");
  assert.equal(canMerge(p), false);
  assert.equal(prStage(p), "approved_blocked");

  for (const [why, q] of [
    ["back in the queue", approved({ dequeued: removal(), queued: true })],
    ["a new head", approved({ dequeued: removal(), headSha: "bbb222" })],
    ["taken out by hand", approved({ dequeued: removal({ reason: "other" }) })],
  ] as const) {
    assert.deepEqual(workItems(q, "me"), [], why);
    if (!q.queued) assert.equal(prStage(q), "ready", why);
  }

  const conflict = approved({ dequeued: removal({ reason: "merge_conflict", checks: [] }) });
  const [c] = workItems(conflict, "me");
  assert.equal(c?.fp, "queue:merge_conflict");
  assert.match(c?.text ?? "", /doesn't merge with main and the PRs ahead of it/);
  assert.equal(triggerOf(c as never), "conflicts");
  assert.deepEqual(
    actionable(conflict, "me", new Map(), ["checks"]).items,
    [],
    "a conflict's removal waits where conflicts don't start rounds",
  );
});

// ------------------------------------------------------------------------------------------------- coming back
let w: World;
beforeEach(() => {
  setClock(Temporal.Instant.from("2026-12-18T09:00:00Z").epochMilliseconds);
  w = world();
});
afterEach(() => {
  w.cleanup();
  setClock(null);
});

test("the queue taking it out again for the same failing job, after rounds on it, comes back: a step-back, not a round each time", () => {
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
  const runRound = () => {
    const id = getPr(w.db, "acme/app#1")?.ticket as string;
    const { epoch } = claim(w.db, "conductor", id, "w", 60_000);
    release(w.db, `agent:worker-${id}`, id, epoch, { to: "done" });
  };
  const stepBacks = () => (w.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE stage = 'stepback'").get() as { n: number }).n;
  const heads = ["aaa111", "bbb222", "ccc333"];
  for (const [i, head] of heads.entries()) {
    // Into the queue (auto-merge puts it back after each push), then out again on its lockfile job.
    gh.set(approved({ headSha: head, queued: true, updatedAt: `2026-12-18T1${i}:00:00Z` }));
    assert.deepEqual(syncPrs(c).queued, [], `in the queue (${head})`);
    gh.set(approved({ headSha: head, updatedAt: `2026-12-18T1${i}:30:00Z`, dequeued: removal({ head, at: `2026-12-18T1${i}:30:00Z` }) }));
    const r = syncPrs(c);
    if (i < 2) {
      assert.deepEqual(r.queued, ["acme/app#1"], `removal ${i + 1}: a round`);
      assert.ok(prStates(getPr(w.db, "acme/app#1") as never).includes("dequeued"));
      runRound();
    } else {
      assert.deepEqual(r.queued, [], "a third removal after two rounds on it: no third round");
    }
  }
  assert.equal(stepBacks(), 1, "it steps back");
  assert.match(prStatus(getPr(w.db, "acme/app#1") as never)?.waiting ?? "", /stepping back/);
});
