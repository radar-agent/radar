import assert from "node:assert/strict";
import { GhCli } from "../../src/forge/github/github.ts";
import { getPr } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

// biome-ignore lint/suspicious/noExplicitAny: GitHub's GraphQL JSON
type Node = Record<string, any>;

/** GitHub answering GhCli's full read of a PR whose checks run past a page of 100: `conclusions`, in order. */
class ManyChecks extends GhCli {
  private readonly conclusions: string[];
  constructor(conclusions: string[]) {
    super({ bin: "gh-not-run" });
    this.conclusions = conclusions;
  }
  protected override graphql(query: string): Node {
    if (query.includes("nodes(ids:")) return { nodes: [] };
    const n = Number(/pullRequest\(number: (\d+)\)/.exec(query)?.[1]);
    const from = Number(/contexts\(first: 100, after: "c(\d+)"\)/.exec(query)?.[1] ?? 0);
    const nodes = this.conclusions.slice(from, from + 100).map((conclusion, i) => ({
      __typename: "CheckRun",
      name: `shard-${from + i}`,
      status: "COMPLETED",
      conclusion,
      startedAt: "2026-12-21T10:00:00Z",
      detailsUrl: "https://github.com/acme/app/actions/runs/77/job/1",
    }));
    const pageInfo = { hasNextPage: from + 100 < this.conclusions.length, endCursor: `c${from + 100}` };
    const commit = { statusCheckRollup: { state: "FAILURE", contexts: { pageInfo, nodes } } };
    const pullRequest = {
      id: `PR_${n}`,
      number: n,
      url: `https://github.com/acme/app/pull/${n}`,
      title: `Change ${n}`,
      state: "OPEN",
      isDraft: false,
      updatedAt: "2026-12-21T10:05:00Z",
      author: { login: "me" },
      headRefName: `radar/rd-${n}`,
      headRefOid: `head${n}`,
      headRepositoryOwner: { login: "acme" },
      baseRefName: "main",
      reviewDecision: null,
      changedFiles: 2,
      repository: { name: "app", owner: { login: "acme" } },
      commits: { nodes: [{ commit }] },
    };
    return { t0: { pullRequest }, repository: { pullRequest, object: commit } };
  }
}

// GitHub's overall state counts a cancelled check as a failure. On a PR with more checks than one read lists, the rest
// are read too, so what each of them says decides.
export default {
  id: "cancelled-check-past-page",
  incident:
    "2026-12-21: PRs with more than 100 checks each cost a round with nothing to fix: a check past the first 100 had been " +
    "cancelled, GitHub's overall state said failure, and Radar couldn't see which check it was.",
  start: { start: "2026-12-21T10:06:00Z" },
  async run(sim) {
    const passed = (n: number) => Array.from({ length: n }, () => "SUCCESS");
    const read = (n: number, conclusions: string[]) => {
      const [p] = new ManyChecks(conclusions).details([{ owner: "acme", name: "app", number: n }]);
      assert.ok(p);
      sim.pr(n, { ...p, mergeable: "MERGEABLE", mergeState: "UNSTABLE" });
    };
    read(430, [...passed(130), "CANCELLED", ...passed(9)]);
    read(431, [...passed(230), "FAILURE", ...passed(9)]);

    assert.deepEqual(sim.sync().queued, ["acme/app#431"], "a cancelled check is no failure, on any page; a failed one is");
    const items = (n: number) =>
      (JSON.parse(getPr(sim.db, `acme/app#${n}`)?.status ?? "{}") as { items: { key: string }[] }).items.map((i) => i.key);
    assert.deepEqual(items(430), []);
    assert.deepEqual(items(431), ["check:shard-230:head431"], "and the round is told which check failed");
  },
} satisfies Incident;
