// GitHub's gateway gives up on a query after ten seconds (a 502 or 504), so every PR read is paged or batched, and a
// batch the gateway drops is read again in halves (src/forge/github/github.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { DETAIL_BATCH, GhCli, GitHubError, inBatches, PAGES, SEARCH_PAGE, TRACK_BATCH } from "../src/forge/github/github.ts";
import type { Read } from "../src/prs/findings.ts";

// biome-ignore lint/suspicious/noExplicitAny: GitHub's GraphQL JSON
type Node = Record<string, any>;

const node = (n: number, state = "OPEN"): Node => ({
  id: `PR_${n}`,
  number: n,
  url: `https://github.com/acme/app/pull/${n}`,
  title: `Change ${n}`,
  state,
  isDraft: false,
  updatedAt: "2026-12-04T10:00:00Z",
  author: { login: "me" },
  headRefName: `radar/rd-${n}`,
  headRefOid: `head${n}`,
  headRepositoryOwner: { login: "acme" },
  baseRefName: "main",
  reviewDecision: null,
  repository: { name: "app", owner: { login: "acme" } },
  commits: { nodes: [] },
});

/** GitHub, answering the queries GhCli sends: `ours` open PRs authored by the viewer, `closed` ones only reachable by
 *  number, and a gateway that drops any query naming more than `limit` PRs. */
class Fake extends GhCli {
  queries: string[] = [];
  private readonly ours: number;
  private readonly closed: number[];
  private readonly limit: number;
  constructor(ours: number, closed: number[] = [], limit = Number.POSITIVE_INFINITY) {
    super({ bin: "gh-not-run" });
    this.ours = ours;
    this.closed = closed;
    this.limit = limit;
  }
  protected override graphql(query: string): Node {
    this.queries.push(query);
    const first = Number(/search\([^)]*first: (\d+)/.exec(query)?.[1] ?? 0);
    const aliases = [...query.matchAll(/(t\d+): repository\(owner: "acme", name: "app"\) \{ pullRequest\(number: (\d+)\)/g)];
    if (Math.max(first, aliases.length) > this.limit) throw new GitHubError("GitHub: gh: HTTP 504");
    const d: Node = { rateLimit: { remaining: 4900, limit: 5000, resetAt: "2026-12-04T11:00:00Z", cost: 1 } };
    if (/^\s*viewer \{/m.test(query)) d.viewer = { login: "me" };
    const page = (all: number[], alias: string) => {
      const m = new RegExp(`${alias}: search\\([^)]*?(?:after: "c(\\d+)")?\\)`).exec(query);
      if (!m) return;
      const from = m[1] ? Number(m[1]) : 0;
      const nodes = all.slice(from, from + first).map((n) => node(n));
      d[alias] = { pageInfo: { hasNextPage: from + first < all.length, endCursor: `c${from + first}` }, nodes };
    };
    page(
      Array.from({ length: this.ours }, (_, i) => i + 1),
      "ours",
    );
    page([], "asked");
    for (const [, a, n] of aliases) {
      const num = Number(n);
      const known = num <= this.ours || this.closed.includes(num);
      d[a as string] = { pullRequest: known ? node(num, this.closed.includes(num) ? "MERGED" : "OPEN") : null };
    }
    return d;
  }
}

const ref = (n: number) => ({ owner: "acme", name: "app", number: n });

test("the poll pages through every open PR, past the old 50, and asks only for the followed PRs the searches missed", () => {
  const gh = new Fake(60, [200, 201]);
  const poll = gh.poll({ repos: ["acme/app"], tracked: [ref(3), ref(59), ref(200), ref(201)] });
  assert.equal(poll.ours.length, 60, "all 60 open PRs, not the first 50");
  assert.equal(poll.viewer, "me");
  assert.equal(poll.rate.remaining, 4900);
  assert.deepEqual([...poll.tracked.keys()].sort(), ["acme/app#200", "acme/app#201", "acme/app#3", "acme/app#59"]);
  assert.equal(poll.tracked.get("acme/app#200")?.state, "MERGED", "a merged one still reads, by number");
  const searches = gh.queries.filter((q) => q.includes("search("));
  assert.equal(searches.length, Math.ceil(60 / SEARCH_PAGE), "one query per page");
  assert.equal(searches.filter((q) => /^\s*viewer \{/m.test(q)).length, 1, "the viewer is asked once");
  const byNumber = gh.queries.filter((q) => q.includes("pullRequest(number:"));
  assert.equal(byNumber.length, 1);
  assert.doesNotMatch(byNumber[0] as string, /number: (3|59)\)/, "PRs the search returned aren't asked for again");
});

test("a search page the gateway drops is asked for again, smaller", () => {
  const gh = new Fake(30, [], 10);
  const poll = gh.poll({ repos: ["acme/app"], tracked: [] });
  assert.equal(poll.ours.length, 30);
  assert.ok(
    gh.queries.some((q) => /first: 7\b/.test(q)),
    "25 → 13 → 7, which goes through",
  );
});

test("followed PRs and full reads go in batches, and a batch the gateway drops is read in halves", () => {
  const closed = Array.from({ length: 2 * TRACK_BATCH }, (_, i) => 500 + i);
  const gh = new Fake(0, closed, 6);
  const poll = gh.poll({ repos: ["acme/app"], tracked: closed.map(ref) });
  assert.equal(poll.tracked.size, closed.length, "every followed PR read");
  const byNumber = gh.queries.filter((q) => q.includes("pullRequest(number:") && !q.includes("search("));
  const sizes = byNumber.map((q) => (q.match(/pullRequest\(number:/g) ?? []).length);
  assert.deepEqual(sizes.slice(0, 3), [TRACK_BATCH, TRACK_BATCH / 2, TRACK_BATCH / 4], "20 dropped, then 10, then 5 went through");

  const details = new Fake(12, [], 3).details(Array.from({ length: 12 }, (_, i) => ref(i + 1)));
  assert.equal(details.length, 12);
  assert.ok(DETAIL_BATCH <= 4, "full reads (50 checks, 50 threads each) go a few at a time");
});

test("a full read pages through every check and thread; a page of checks it can't read leaves the rest unlisted", () => {
  /** One PR with `total` checks, its later pages answered by `later`. */
  class Checks extends GhCli {
    pages = 0;
    private readonly total: number;
    private readonly later: (page: number) => void;
    constructor(total: number, later: (page: number) => void = () => {}) {
      super({ bin: "gh-not-run" });
      this.total = total;
      this.later = later;
    }
    protected override graphql(query: string): Node {
      const thread = (id: string) => ({ id, isResolved: false, isOutdated: false, comments: { nodes: [] } });
      if (query.includes("node(id:")) {
        assert.match(query, /node\(id: "PR_1"\).*reviewThreads\(first: 100, after: "t1"\)/);
        return { node: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [thread("late")] } } };
      }
      const from = Number(/contexts\(first: 100, after: "c(\d+)"\)/.exec(query)?.[1] ?? 0);
      if (from) {
        this.later(++this.pages);
        assert.match(query, /object\(oid: "head1"\)/, "asked of the commit, which can't move");
        assert.match(query, /isRequired\(pullRequestNumber: 1\)/);
      }
      const nodes = Array.from({ length: Math.min(100, this.total - from) }, (_, i) => ({
        __typename: "CheckRun",
        name: `check-${from + i}`,
        status: "COMPLETED",
        conclusion: "SUCCESS",
        startedAt: "2026-12-04T10:00:00Z",
        detailsUrl: null,
      }));
      const contexts = { pageInfo: { hasNextPage: from + 100 < this.total, endCursor: `c${from + 100}` }, nodes };
      const statusCheckRollup = { state: "SUCCESS", contexts };
      const pullRequest = {
        ...node(1),
        reviewThreads: { pageInfo: { hasNextPage: true, endCursor: "t1" }, nodes: [thread("early")] },
        commits: { nodes: [{ commit: { statusCheckRollup } }] },
      };
      return { t0: { pullRequest }, repository: { object: { statusCheckRollup } } };
    }
  }
  const read = (gh: Checks) => {
    const [p] = gh.details([ref(1)]) as Read[];
    assert.deepEqual(
      p?.threads.map((t) => t.id),
      ["early", "late"],
    );
    return { checks: p?.checks.length, more: p?.moreChecks, pages: gh.pages };
  };
  assert.deepEqual(read(new Checks(90)), { checks: 90, more: false, pages: 0 }, "nothing past the first page, nothing asked");
  assert.deepEqual(read(new Checks(240)), { checks: 240, more: false, pages: 2 });
  assert.deepEqual(
    read(
      new Checks(240, (page) => {
        if (page === 2) throw new GitHubError("GitHub: gh: HTTP 502");
      }),
    ),
    { checks: 200, more: true, pages: 2 },
    "what was read is kept",
  );
  const most = 100 * PAGES;
  assert.deepEqual(read(new Checks(most + 50)), { checks: most, more: true, pages: PAGES - 1 });
});

test("only a gateway error splits a batch; any other error, or one PR that still times out, is thrown", () => {
  assert.throws(
    () =>
      inBatches([1, 2, 3, 4], 4, () => {
        throw new GitHubError("GitHub: Could not resolve to a Repository");
      }),
    /Could not resolve/,
  );
  assert.throws(
    () =>
      inBatches([1, 2], 2, () => {
        throw new GitHubError("GitHub: gh: HTTP 502");
      }),
    /HTTP 502/,
  );
  assert.deepEqual(
    inBatches([1, 2, 3, 4, 5], 5, (c) => {
      if (c.length > 2)
        throw new GitHubError("GitHub: Something went wrong while executing your query. This may be the result of a timeout");
      return c.map((x) => x * 10);
    }),
    [10, 20, 30, 40, 50],
    "every item, in order",
  );
});

// ------------------------------------------------------------------------------------------------- a merge's build
const run = (name: string, conclusion: string | null, o: Node = {}): Node => ({
  __typename: "CheckRun",
  id: `CR_${name}`,
  name,
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion,
  startedAt: "2026-12-04T10:00:00Z",
  detailsUrl: `https://github.com/acme/app/actions/runs/5/job/${name}`,
  ...o,
});
const suite = (event: string, conclusion: string | null, createdAt = "2026-12-04T10:00:00Z"): Node => ({
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion,
  createdAt,
  workflowRun: { event, url: "https://github.com/acme/app/actions/runs/6", workflow: { name: "CI" } },
});
/** GitHub answering for a merged PR whose merge commit has these checks and workflow runs, 50 a page. `said`: what it
 *  says of a failed check, by id. */
class Merged extends GhCli {
  asked: string[] = [];
  private readonly checks: Node[];
  private readonly suites: Node[];
  private readonly said: Record<string, Node>;
  constructor(checks: Node[], suites: Node[] = [suite("push", "SUCCESS")], said: Record<string, Node> = {}) {
    super({ bin: "gh-not-run" });
    this.checks = checks;
    this.suites = suites;
    this.said = said;
  }
  protected override graphql(query: string): Node {
    this.asked.push(query);
    if (query.includes("nodes(ids:"))
      return { nodes: [...query.matchAll(/"(CR_[^"]+)"/g)].map(([, id]) => ({ id, ...this.said[id as string] })) };
    const page = (all: Node[], list: string) => {
      const m = new RegExp(`${list}\\(first: 100(?:, after: "c(\\d+)")?\\)`).exec(query);
      const from = Number(m?.[1] ?? 0);
      return { pageInfo: { hasNextPage: from + 50 < all.length, endCursor: `c${from + 50}` }, nodes: all.slice(from, from + 50) };
    };
    const commit = {
      oid: "m1",
      statusCheckRollup: { contexts: page(this.checks, "contexts") },
      checkSuites: page(this.suites, "checkSuites"),
    };
    return { repository: { pullRequest: { merged: true, mergeCommit: commit }, object: commit } };
  }
}
const notPassed = (gh: Merged) => (gh.mergeBuild(ref(1))?.checks ?? []).filter((c) => c.state !== "pass").map((c) => [c.name, c.state]);

test("a merge's build is read whole: a failure past the first page of checks is seen", () => {
  const checks = Array.from({ length: 60 }, (_, i) => run(`check-${i + 1}`, i === 54 ? "FAILURE" : "SUCCESS"));
  const gh = new Merged(checks);
  assert.equal(gh.mergeBuild(ref(1))?.checks.length, 60);
  assert.deepEqual(notPassed(gh), [["check-55", "fail"]]);
});

test("a merge's build isn't over while a workflow run on its commit is, or once one was cancelled, whatever the checks so far say", () => {
  const passed = [run("build", "SUCCESS")];
  assert.deepEqual(notPassed(new Merged(passed)), []);
  assert.deepEqual(notPassed(new Merged(passed, [suite("push", null)])), [["CI (push)", "pending"]], "jobs still to start");
  assert.deepEqual(
    notPassed(new Merged(passed, [suite("merge_group", "SUCCESS"), suite("push", "CANCELLED")])),
    [["CI (push)", "pending"]],
    "the queue's run doesn't stand in for the push's",
  );
  assert.deepEqual(
    notPassed(new Merged(passed, [suite("push", "CANCELLED"), suite("push", "SUCCESS", "2026-12-04T10:05:00Z")])),
    [],
    "the newest run of a workflow decides",
  );
  assert.deepEqual(notPassed(new Merged(passed, [suite("push", "STARTUP_FAILURE")])), [["CI (push)", "fail"]], "it has no job to say so");
  assert.deepEqual(
    notPassed(new Merged([run("build", "FAILURE")], [suite("push", "FAILURE")])),
    [["build", "fail"]],
    "a failed run whose job says so is one failure",
  );
  assert.deepEqual(notPassed(new Merged(passed, [suite("schedule", null), suite("issue_comment", "CANCELLED"), { status: "QUEUED" }])), []);
  const many = [...Array.from({ length: 70 }, () => suite("schedule", "SUCCESS")), suite("push", null)];
  assert.deepEqual(notPassed(new Merged(passed, many)), [["CI (push)", "pending"]], "runs are paged too");
});

test("a failure is asked about by itself: a lost runner or a failed setup is the runner's, on a merge's build and a PR alike", () => {
  const lost =
    "The self-hosted runner lost communication with the server. Verify the machine is running and has a healthy network connection.";
  const said = {
    CR_analyze: { annotations: { nodes: [{ message: "Node 20 is deprecated" }, { message: lost }] } },
    CR_e2e: { steps: { nodes: [{ name: "Run actions/checkout@v4", conclusion: "FAILURE" }] } },
    CR_test: { title: "2 tests failed", steps: { nodes: [{ name: "Run tests", conclusion: "FAILURE" }] } },
  };
  const gh = new Merged([run("analyze", "FAILURE"), run("e2e", "FAILURE"), run("test", "FAILURE"), run("lint", "SUCCESS")], [], said);
  const by = new Map(gh.mergeBuild(ref(1))?.checks.map((c) => [c.name, c]));
  assert.match(by.get("analyze")?.infra ?? "", /its runner was lost .*lost communication with the server/);
  assert.match(by.get("e2e")?.infra ?? "", /actions\/checkout/);
  assert.equal(by.get("test")?.infra, undefined);
  assert.equal(by.get("test")?.summary, "2 tests failed");
  assert.equal(gh.asked.length, 2, "one more request, for the failures alone");
  assert.doesNotMatch(gh.asked[1] as string, /CR_lint/);
  const clean = new Merged([run("lint", "SUCCESS")]);
  clean.mergeBuild(ref(1));
  assert.equal(clean.asked.length, 1);

  class Pr extends Merged {
    protected override graphql(query: string): Node {
      if (query.includes("nodes(ids:")) return super.graphql(query);
      const contexts = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [run("analyze", "FAILURE")] };
      return {
        t0: { pullRequest: { ...node(1), commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts } } }] } } },
      };
    }
  }
  assert.match(new Pr([], [], said).details([ref(1)])[0]?.checks[0]?.infra ?? "", /runner was lost/);
});
