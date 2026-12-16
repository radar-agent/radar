import assert from "node:assert/strict";
import { toSnap } from "../../src/forge/github/github.ts";
import { getPr, type PrStatus, prStage } from "../../src/prs/prs.ts";
import type { Incident } from "../sim.ts";

type Run = { name: string; conclusion: string | null; required: boolean };

/** A PR as GitHub answers for it: a red check its base doesn't require, and one it does; `open` review threads. */
const fromGitHub = (runs: Run[], open = 0) => {
  const count = new Map<string, number>();
  for (const r of runs) count.set(r.conclusion ?? "IN_PROGRESS", (count.get(r.conclusion ?? "IN_PROGRESS") ?? 0) + 1);
  const threads = [0, 1].map((i) => ({
    id: `T${i}`,
    isResolved: i >= open,
    isOutdated: false,
    path: "src/a.ts",
    line: 4,
    comments: {
      nodes: [
        { id: `C${i}`, author: { __typename: "User", login: "ana" }, authorAssociation: "MEMBER", body: "Why?", url: "", createdAt: "" },
      ],
    },
  }));
  return toSnap({
    id: "PR_140",
    number: 140,
    url: "https://github.com/acme/app/pull/140",
    title: "Change 140",
    state: "OPEN",
    isDraft: false,
    updatedAt: "2026-12-15T17:35:14Z",
    author: { login: "me" },
    headRefName: "radar/rd-140",
    headRefOid: "head140",
    headRepositoryOwner: { login: "acme" },
    baseRefName: "main",
    mergeable: "MERGEABLE",
    mergeStateStatus: runs.some((r) => r.required && r.conclusion !== "SUCCESS") ? "BLOCKED" : "UNSTABLE",
    reviewDecision: "APPROVED",
    repository: { name: "app", owner: { login: "acme" } },
    openThreads: { nodes: threads },
    reviewThreads: { nodes: threads },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: "FAILURE",
              counts: { checkRunCountsByState: [...count].map(([state, n]) => ({ state, count: n })), statusContextCountsByState: [] },
              contexts: {
                pageInfo: { hasNextPage: false },
                nodes: runs.map((r) => ({
                  __typename: "CheckRun",
                  name: r.name,
                  status: r.conclusion ? "COMPLETED" : "IN_PROGRESS",
                  conclusion: r.conclusion,
                  startedAt: "2026-12-15T17:35:35Z",
                  detailsUrl: null,
                  isRequired: r.required,
                })),
              },
            },
          },
        },
      ],
    },
  });
};

export default {
  id: "check-finished-unseen",
  incident:
    "2026-12-15: a PR's last check passed at 17:37Z and Radar still showed it running two hours later. A full read waits for " +
    "the PR's overall state or updatedAt to move, and with another check red the overall state stayed FAILURE throughout.",
  start: { start: "2026-12-15T17:36:00Z" },
  async run(sim) {
    const read = () => JSON.parse(getPr(sim.db, "acme/app#140")?.status ?? "{}") as PrStatus;
    const audit = { name: "audit", conclusion: "FAILURE", required: false };
    sim.pr(140, fromGitHub([audit, { name: "test", conclusion: null, required: true }], 1));
    sim.sync();
    assert.equal(read().snap.checks.find((c) => c.name === "test")?.state, "pending");

    // The merge state is the same until the required check passes, so here only the check itself moves.
    const merged = fromGitHub([audit, { name: "test", conclusion: "SUCCESS", required: true }], 1);
    sim.pr(140, { ...merged, mergeState: "BLOCKED" });
    sim.sync();
    assert.equal(read().snap.checks.find((c) => c.name === "test")?.state, "pass", "the next read sees the check finish");
    assert.equal(prStage(read().snap), "feedback");

    // Someone resolves the thread on the host: nothing else about the PR moves.
    sim.pr(140, fromGitHub([audit, { name: "test", conclusion: "SUCCESS", required: true }], 1));
    sim.sync();
    sim.pr(140, fromGitHub([audit, { name: "test", conclusion: "SUCCESS", required: true }], 0));
    sim.sync();
    assert.equal(prStage(read().snap), "ready", "the red check isn't required, and no thread is open");
  },
} satisfies Incident;
