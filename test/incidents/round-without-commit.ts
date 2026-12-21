import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handBack } from "../../src/conductor/handback.ts";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import { openFindings, type Raw, setOutcome } from "../../src/review/gate.ts";
import { draftPath } from "../../src/tasks/pr-draft.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

const finding: Raw = {
  file: "report.ts",
  line: 1,
  kind: "correctness",
  severity: "important",
  summary: "the facility check's result is never read",
  failure_scenario: "a template for a closed facility is created",
};

/** The worker on `id` commits a change (or nothing, for a round that changes nothing) and writes its PR draft. */
function work(sim: Sim, id: string, line: string | null): string {
  const slot = slotOfTicket(sim.db, id);
  assert.ok(slot, `${id} runs in a checkout`);
  if (line !== null) {
    writeFileSync(join(slot.path, `${id}.ts`), `export const create = async () => { ${line} };\n`);
    g(slot.path, "add", ".");
    g(slot.path, "commit", "-qm", "fix(reports): await the facility check");
  }
  writeFileSync(draftPath(sim.w.home, id), "# Await the facility check\n\nA template was created before the check finished.\n");
  return slot.path;
}

/** `radar done`, then the run ends and the hub settles the hand-back with these reviewers. Returns how many reviews and
 *  verifications they were asked for. */
async function handsBack(sim: Sim, id: string, cwd: string, o: { findings?: Raw[]; verdict?: string } = {}) {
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
  assert.equal(r.done, "pending", JSON.stringify(r));
  const asked = { reviews: 0, verifies: 0 };
  const real = gateReviewers.make;
  gateReviewers.make = () => ({
    review: () => {
      asked.reviews++;
      return [{ source: "claude/subscription/opus", findings: o.findings ?? [] }];
    },
    verify: () => {
      asked.verifies++;
      return { verdict: o.verdict ?? "confirmed", reason: "traced it" };
    },
  });
  try {
    const api = new LocalWorkerApi(sim.wc, id, epoch);
    const end = { code: 0, why: "", harnessError: "", stopped: null, lastWords: "", steps: [], usage: NO_USAGE, model: null, ms: 600_000 };
    const { quick } = await api.ended({ ...end, cwd });
    await api.finish({ ...end, cwd, quick });
  } finally {
    gateReviewers.make = real;
  }
  return asked;
}

/** The repo's pre-push hook: a spec that fails the first `times` runs, then passes. Returns how many times it ran. */
function flakyHook(sim: Sim, times: number): () => number {
  const hooks = g(sim.w.clone, "rev-parse", "--path-format=absolute", "--git-path", "hooks").trim();
  mkdirSync(hooks, { recursive: true });
  const count = join(sim.w.dir, `hook-runs-${times}`);
  writeFileSync(
    join(hooks, "pre-push"),
    `#!/bin/sh\necho x >> "${count}"\nif [ "$(wc -l < "${count}")" -le ${times} ]; then echo "1 failing: report spec timed out" >&2; exit 1; fi\nexit 0\n`,
  );
  chmodSync(join(hooks, "pre-push"), 0o755);
  return () => (existsSync(count) ? readFileSync(count, "utf8").trim().split("\n").length : 0);
}

export default {
  id: "round-without-commit",
  incident:
    "2026-12-21: two tickets on the graph handed a round back with no new commit: one whose push a flaky pre-push spec had " +
    "refused, one whose worker answered its finding instead of changing the code. The gate skipped the head it had " +
    "already reviewed, the build loop ended held, and each sat in review with no PR until the lead opened it by hand.",
  start: { start: "2026-12-21T04:18:00Z", maxWorkers: 1, host: true },
  async run(sim) {
    // A push the repo's hook refuses once (a flaky spec): the push runs the hook again at once, it passes, and the PR
    // opens with no round.
    const runs = flakyHook(sim, 1);
    const z = sim.ticket("Reports: list templates by facility");
    assert.deepEqual(await sim.tick(), [z.id]);
    let cwd = work(sim, z.id, "await listByFacility();");
    await handsBack(sim, z.id, cwd);
    assert.equal(runs(), 2, "the hook refused, then passed on its rerun");
    assert.equal(sim.get(z.id).status, "done");
    assert.equal(sim.gh.created.length, 1);

    // A hook that refuses twice: back to the worker, who finds nothing to change. The head passed review already, so it
    // goes straight to the push again, and the PR opens.
    const hookRuns = flakyHook(sim, 2);
    const a = sim.ticket("Reports: await the facility check before creating a template");
    assert.deepEqual(await sim.tick(), [a.id]);
    cwd = work(sim, a.id, "await checkFacility();");
    const first = await handsBack(sim, a.id, cwd);
    assert.equal(first.reviews, 1);
    assert.equal(hookRuns(), 2, "the hook ran, failed, ran again and failed again");
    assert.equal(sim.get(a.id).status, "todo", "the hook's refusal goes back to the worker");
    assert.equal(sim.gh.created.length, 1);

    assert.deepEqual(await sim.tick(), [a.id]);
    cwd = work(sim, a.id, null);
    const again = await handsBack(sim, a.id, cwd);
    assert.equal(again.reviews, 0, "the same head isn't reviewed twice");
    assert.equal(sim.gh.created.length, 2, "the push goes again, and the PR opens");
    assert.equal(sim.get(a.id).status, "done");

    // A blocked review whose finding the worker refutes, with no new commit: the verifier reads the finding again beside
    // the answer, agrees, and the change passes and opens its PR.
    const b = sim.ticket("Templates: validate a template's fields before saving it");
    assert.deepEqual(await sim.tick(), [b.id]);
    cwd = work(sim, b.id, "await validationChecks();");
    await handsBack(sim, b.id, cwd, { findings: [finding] });
    assert.equal(sim.get(b.id).status, "todo", "blocked: a round");
    assert.deepEqual(await sim.tick(), [b.id]);
    for (const f of openFindings(sim.db, b.id))
      setOutcome(
        sim.db,
        `agent:worker-${b.id}`,
        f.id,
        "refuted",
        "validationChecks throws on a closed facility; its result needs no reading",
      );
    cwd = work(sim, b.id, null);
    const argued = await handsBack(sim, b.id, cwd, { verdict: "rejected" });
    assert.equal(argued.reviews, 0, "no new review of the same head");
    assert.equal(argued.verifies, 1, "the finding is verified again, beside the answer");
    assert.equal(sim.get(b.id).status, "done", "the answer held: it passed and its PR opened");
    assert.equal(sim.gh.created.length, 3);

    // The same, where the verifier still confirms the finding: another round would change nothing, so it steps back
    // instead of sitting in review.
    const c = sim.ticket("Templates: copy a template with its fields");
    assert.deepEqual(await sim.tick(), [c.id]);
    cwd = work(sim, c.id, "return copy(template);");
    await handsBack(sim, c.id, cwd, { findings: [{ ...finding, file: `${c.id}.ts` }] });
    assert.deepEqual(await sim.tick(), [c.id]);
    for (const f of openFindings(sim.db, c.id)) setOutcome(sim.db, `agent:worker-${c.id}`, f.id, "refuted", "copy() validates already");
    cwd = work(sim, c.id, null);
    await handsBack(sim, c.id, cwd, { verdict: "confirmed" });
    assert.equal(sim.stepBacks().length, 1, "a step-back decides between the worker and the verifier");
    assert.equal(sim.get(c.id).status, "backlog", "waiting on the step-back, not sitting in review");
    assert.equal(sim.gh.created.length, 3);
  },
} satisfies Incident;
