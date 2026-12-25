// GitHub's gateway gives up on a query after ten seconds (a 502 or 504), so every PR read is paged or batched, and a
// batch the gateway drops is read again in halves (src/forge/github/github.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECK_PAGES, DETAIL_BATCH, GhCli, GitHubError, inBatches, SEARCH_PAGE, TRACK_BATCH } from "../src/forge/github/github.ts";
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

test("a full read pages through every check; a page it can't read, or a head that moved, leaves the rest unlisted", () => {
  /** One PR with `total` checks, its later pages answered by `later`. */
  class Checks extends GhCli {
    pages = 0;
    private readonly total: number;
    private readonly later: (page: number) => string;
    constructor(total: number, later: (page: number) => string = () => "head1") {
      super({ bin: "gh-not-run" });
      this.total = total;
      this.later = later;
    }
    protected override graphql(query: string): Node {
      const from = Number(/contexts\(first: 100, after: "c(\d+)"\)/.exec(query)?.[1] ?? 0);
      const headRefOid = from ? this.later(++this.pages) : "head1";
      const nodes = Array.from({ length: Math.min(100, this.total - from) }, (_, i) => ({
        __typename: "CheckRun",
        name: `check-${from + i}`,
        status: "COMPLETED",
        conclusion: "SUCCESS",
        startedAt: "2026-12-04T10:00:00Z",
        detailsUrl: null,
      }));
      const contexts = { pageInfo: { hasNextPage: from + 100 < this.total, endCursor: `c${from + 100}` }, nodes };
      const pullRequest = {
        ...node(1),
        headRefOid,
        commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts } } }] },
      };
      return { t0: { pullRequest }, repository: { pullRequest } };
    }
  }
  const read = (gh: Checks) => {
    const [p] = gh.details([ref(1)]) as Read[];
    return { checks: p?.checks.length, more: p?.moreChecks, pages: gh.pages };
  };
  assert.deepEqual(read(new Checks(90)), { checks: 90, more: false, pages: 0 }, "nothing past the first page, nothing asked");
  assert.deepEqual(read(new Checks(240)), { checks: 240, more: false, pages: 2 });
  assert.deepEqual(
    read(
      new Checks(240, (page) => {
        if (page === 2) throw new GitHubError("GitHub: gh: HTTP 502");
        return "head1";
      }),
    ),
    { checks: 200, more: true, pages: 2 },
    "what was read is kept",
  );
  assert.deepEqual(read(new Checks(240, () => "head2")), { checks: 100, more: true, pages: 1 }, "another head's checks aren't this one's");
  const most = 100 * CHECK_PAGES;
  assert.deepEqual(read(new Checks(most + 50)), { checks: most, more: true, pages: CHECK_PAGES - 1 });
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
