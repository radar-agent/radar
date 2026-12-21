import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { handBack } from "../../src/conductor/handback.ts";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import * as execs from "../../src/flows/data/wf-execs.ts";
import * as loops from "../../src/flows/data/wf-loops.ts";
import * as runs from "../../src/flows/data/wf-runs.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import { findRepo } from "../../src/pool/repos.ts";
import { getPr, pushPrFastForward } from "../../src/prs/prs.ts";
import type { PrRow } from "../../src/prs/row.ts";
import { STAGE } from "../../src/tasks/stages.ts";
import { draftPath } from "../../src/tasks/pr-draft.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

/** The worker on `id` commits its change and writes its PR draft: the commit's sha. */
function commits(sim: Sim, id: string, line: string): { sha: string; cwd: string } {
  const slot = slotOfTicket(sim.db, id);
  assert.ok(slot, `${id} runs in a checkout`);
  writeFileSync(join(slot.path, "report.ts"), `export const create = async () => { ${line} };\n`);
  g(slot.path, "add", ".");
  g(slot.path, "commit", "-qm", "fix(reports): await the facility check before creating a template");
  writeFileSync(draftPath(sim.w.home, id), "# Await the facility check\n\nA template was created before the check finished.\n");
  return { sha: g(slot.path, "rev-parse", "HEAD").trim(), cwd: slot.path };
}

/** `radar done` from the worker on `id`, then its run ends and the hub settles it (the reviewers find nothing). */
async function handsBack(sim: Sim, id: string, cwd: string, gated: boolean) {
  const epoch = sim.get(id).claim_epoch;
  const r = handBack({ ...sim.wc, actor: `agent:worker-${id}` }, id, {
    to: "review",
    outcome: null,
    own: true,
    epoch,
    remote: null,
    remoteFiles: [],
    handoff: "Awaited the facility check.",
  });
  assert.equal(r.done, gated ? "pending" : "finished", `${id} (${sim.get(id).stage}): ${JSON.stringify(r)}`);
  const real = gateReviewers.make;
  gateReviewers.make = () => ({
    review: () => [{ source: "claude/subscription/opus", findings: [] }],
    verify: () => ({ verdict: "plausible", reason: "" }),
  });
  try {
    const api = new LocalWorkerApi(sim.wc, id, epoch);
    const end = { code: 0, why: "", harnessError: "", stopped: null, lastWords: "", steps: [], usage: NO_USAGE, model: null, ms: 600_000 };
    const { quick } = await api.ended({ ...end, cwd });
    await api.finish({ ...end, cwd, quick });
  } finally {
    gateReviewers.make = real;
  }
}

const at = (sim: Sim, run: string) =>
  execs
    .ofRun(sim.db, run)
    .filter((e) => e.status === "running")
    .map((e) => `${e.scope ? `${e.scope}/` : ""}${e.node}`);

export default {
  id: "graph-pr-merges",
  incident:
    "2026-12-21: two tickets whose loop ran on the graph opened their PRs, which merged; their runs sat at the PR loop's " +
    "watch for hours. The PR's row was never tied to the ticket that opened it, and watch looked the PR up by ticket only, " +
    "so it never saw the merge. A round on such a PR would have gone to a new ticket, with a second run on the same PR.",
  start: { start: "2026-12-21T03:24:00Z", maxWorkers: 1, host: true },
  async run(sim) {
    const t = sim.ticket("Reports: await the facility check before creating a template");
    assert.deepEqual(await sim.tick(), [t.id]);
    const run = loops.get(sim.db, t.id)?.run;
    assert.ok(run, "its loop runs on the graph");

    // The review passes and the PR opens on the host; the ticket is done, and its run follows the PR.
    const built = commits(sim, t.id, "await checkFacility();");
    await handsBack(sim, t.id, built.cwd, true);
    assert.equal(sim.gh.created.length, 1, "the PR opened");
    assert.equal(sim.get(t.id).status, "done");
    assert.deepEqual(at(sim, run), ["pr", "pr#1/watch"]);
    const branch = sim.get(t.id).branch as string;

    // GitHub lists it; a check fails on it. The read ties it to the ticket that opened it, and the run queues the round
    // there: no second ticket, no second run.
    sim.advance("5m");
    const failing = { name: "test", state: "fail" as const, url: null, summary: "1 failing" };
    sim.pr(42, { headRef: branch, headSha: built.sha, checks: [failing], changedFiles: 1 });
    sim.sync();
    assert.equal(sim.prTicket(42), t.id, "the PR is the ticket's");
    assert.equal(sim.get(t.id).status, "todo", "a round on the same ticket");
    assert.equal(sim.get(t.id).stage, STAGE.prRound);
    assert.equal(sim.count("created"), 1, "no ticket of its own for the PR");
    assert.deepEqual(at(sim, run), ["pr", "pr#1/fix", "pr#1/fix#1/round-work"]);

    // The round runs and pushes to the PR itself (radar pr push-fast-forward), as rounds do, and hands back; the run
    // goes back to watching the PR.
    assert.deepEqual(await sim.tick(), [t.id]);
    const round = commits(sim, t.id, "await checkFacility(); await validationChecks();");
    const repo = findRepo(sim.db, sim.get(t.id).repo as string);
    assert.ok(repo);
    pushPrFastForward(sim.wc, `agent:worker-${t.id}`, getPr(sim.db, "acme/app#42") as PrRow, round.cwd, repo);
    await handsBack(sim, t.id, round.cwd, false);
    sim.advance("1m");
    assert.deepEqual(await sim.tick(), [], "the conductor's next pass moves the run, and queues nothing on the old read");
    assert.equal(sim.gh.created.length, 1, "no second PR");
    assert.deepEqual(at(sim, run), ["pr", "pr#2/watch"]);

    // It merges: the next read ends the run.
    sim.advance("10m");
    sim.pr(42, { headRef: branch, headSha: round.sha, state: "MERGED", checks: [{ ...failing, state: "pass" }], changedFiles: 1 });
    sim.sync();
    const r = runs.get(sim.db, run);
    assert.equal(r?.status, "ended", `the run ended (it's at ${at(sim, run).join(", ")})`);
    assert.equal(r?.ended_by, "merged");
  },
} satisfies Incident;
