import assert from "node:assert/strict";
import { toSnap } from "../../src/forge/github/github.ts";
import { getPr } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

/** A PR as GitHub's GraphQL answers for it (the detail fragment in src/forge/github/github.ts), read through the real parser. */
const fromGitHub = (n: number, rollup: string, runs: { conclusion: string | null; at: string; status?: string }[], more = false) =>
  toSnap({
    id: `PR_${n}`,
    number: n,
    url: `https://github.com/acme/app/pull/${n}`,
    title: `Change ${n}`,
    state: "OPEN",
    isDraft: false,
    updatedAt: "2026-12-02T10:05:00Z",
    author: { login: "me" },
    headRefName: `radar/rd-${n}`,
    headRefOid: `head${n}`,
    headRepositoryOwner: { login: "acme" },
    baseRefName: "main",
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: null,
    repository: { name: "app", owner: { login: "acme" } },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: rollup,
              contexts: {
                pageInfo: { hasNextPage: more },
                nodes: runs.map((r, i) => ({
                  __typename: "CheckRun",
                  name: "test",
                  status: r.status ?? "COMPLETED",
                  conclusion: r.conclusion,
                  startedAt: r.at,
                  detailsUrl: `https://github.com/acme/app/actions/runs/${700 + i}/job/1`,
                })),
              },
            },
          },
        },
      ],
    },
  });

export default {
  id: "cancelled-checks",
  incident:
    "2026-12-02: PR rounds cost 184M tokens in 152 runs against 156M in 63 coding runs, partly because a check run GitHub " +
    "cancelled (a newer run of it replaced it) was read as a failure, and each queued a round with nothing to fix.",
  start: { start: "2026-12-02T10:06:00Z" },
  async run(sim) {
    // A push and its pull_request event start the same workflow on one head; its concurrency group cancels the first.
    sim.pr(
      120,
      fromGitHub(120, "FAILURE", [
        { conclusion: "CANCELLED", at: "2026-12-02T10:00:00Z" },
        { conclusion: "SUCCESS", at: "2026-12-02T10:00:20Z" },
      ]),
    );
    // Someone cancels the only run of a required check by hand.
    sim.pr(121, fromGitHub(121, "FAILURE", [{ conclusion: "CANCELLED", at: "2026-12-02T10:00:00Z" }]));
    // A check that really failed, against the newer run of a cancelled one: still a round.
    sim.pr(
      122,
      fromGitHub(122, "FAILURE", [
        { conclusion: "CANCELLED", at: "2026-12-02T10:00:00Z" },
        { conclusion: "FAILURE", at: "2026-12-02T10:00:20Z" },
      ]),
    );
    // A failure past the first 100 checks listed still counts (GitHub's overall state is all there is for it).
    sim.pr(123, fromGitHub(123, "FAILURE", [{ conclusion: "SUCCESS", at: "2026-12-02T10:00:00Z" }], true));

    assert.deepEqual(sim.sync().queued.sort(), ["acme/app#122", "acme/app#123"], "only real failures queue a round");
    const status = (n: number) =>
      JSON.parse(getPr(sim.db, `acme/app#${n}`)?.status ?? "{}") as {
        items: unknown[];
        settled: boolean;
        waiting: string;
        snap: { checks: { state: string }[] };
      };

    const superseded = status(120);
    assert.deepEqual(
      superseded.snap.checks.map((c) => c.state),
      ["pass"],
      "the cancelled run its newer run replaced is no result at all",
    );
    assert.equal(superseded.settled, true, "green: nothing to fix");

    const byHand = status(121);
    assert.deepEqual(
      byHand.snap.checks.map((c) => c.state),
      ["pending"],
      "a lone cancelled run is pending, not a failure",
    );
    assert.equal(byHand.settled, false, "and not a pass: the PR doesn't look green");
    assert.equal(byHand.waiting, "checks still running");
    assert.equal(sim.count("pr_round_queued"), 2);
  },
} satisfies Incident;
