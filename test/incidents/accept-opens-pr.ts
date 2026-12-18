import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { handBack } from "../../src/conductor/handback.ts";
import { gateReviewers } from "../../src/conductor/worker.ts";
import { LocalWorkerApi } from "../../src/conductor/worker-api.ts";
import { NO_USAGE } from "../../src/harness/harness.ts";
import { inboxItems } from "../../src/inbox/inbox.ts";
import { slotOfTicket } from "../../src/pool/pool.ts";
import { draftPath } from "../../src/tasks/pr-draft.ts";
import { setStatus, TicketError } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident, Sim } from "../sim.ts";

type Outcome = "already-done" | "propose" | null;

/** A worker on `id` (started by the conductor) commits `file`, writes its PR draft and hands back, as `radar done`
 *  does: to review, or with `--status done`. */
function commitAndHandBack(sim: Sim, id: string, file: string, outcome: Outcome, to: "review" | "done" = "review") {
  const slot = slotOfTicket(sim.db, id);
  assert.ok(slot, "the worker has a checkout");
  if (file) {
    writeFileSync(join(slot.path, file), `export const apiUrl = process.env.API_URL ?? "http://localhost:3000"; // ${id}\n`);
    g(slot.path, "add", ".");
    g(slot.path, "commit", "-qm", "fix(web): read the API URL from the environment");
    writeFileSync(draftPath(sim.w.home, id), "# Read the API URL from the environment\n\nThe API URL was fixed at build time.\n");
  }
  const ctx = { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, actor: `agent:worker-${id}` };
  const epoch = sim.get(id).claim_epoch;
  const r = handBack(ctx, id, {
    to,
    outcome,
    own: true,
    epoch,
    remote: null,
    remoteFiles: [],
    handoff: outcome
      ? "Proposal: the API URL belongs in the environment, not the build. My commit does it; the brief's approach would break preview deploys."
      : "Done: the API URL comes from the environment.",
  });
  return { r, epoch, slot };
}

/** The run's end on the worker's side: the gate reads the change (reviewers faked: no findings). */
async function runEnds(sim: Sim, id: string, epoch: number, cwd: string) {
  const real = gateReviewers.make;
  gateReviewers.make = () => ({
    review: () => [{ source: "claude/subscription/opus", findings: [] }],
    verify: () => ({ verdict: "plausible", reason: "" }),
  });
  try {
    const api = new LocalWorkerApi(sim.wc, id, epoch);
    const end = {
      code: 0,
      why: "",
      harnessError: "",
      stopped: null,
      lastWords: "",
      steps: [],
      usage: NO_USAGE,
      model: null,
      ms: 600_000,
      cwd,
    };
    const { quick } = await api.ended(end);
    await api.finish({ ...end, quick });
  } finally {
    gateReviewers.make = real;
  }
}

const doneEvents = (sim: Sim, id: string) =>
  sim.db
    .prepare(
      "SELECT COUNT(*) AS n FROM events WHERE ticket = ? AND kind IN ('status', 'released') AND json_extract(payload, '$.to') = 'done'",
    )
    .get(id) as { n: number };

export default {
  id: "accept-opens-pr",
  incident:
    "2026-12: workers on three PR tickets committed finished code and handed back --outcome propose; the lead accepted each and they closed as done, their PRs never opened. Only local work had a guard; a worker's own --status done skipped the gate the same way.",
  start: { start: "2026-12-17T15:00:00Z", maxWorkers: 1 },
  async run(sim) {
    // A PR ticket's worker commits the fix and proposes a different approach than its brief asked for.
    const t = sim.ticket("Web: read the API URL from the environment");
    assert.deepEqual(await sim.tick(), [t.id]);
    const first = commitAndHandBack(sim, t.id, "api-url.ts", "propose");
    assert.equal(first.r.done, "finished", "a proposal skips the gate: the lead decides it");
    assert.equal(sim.get(t.id).outcome, "propose");

    // The lead agrees. Its commit was never reviewed or put in a PR: it goes back for a plain hand-back, which the gate
    // reads and which then opens the PR. It never closes as done with the PR unopened.
    const after = sim.accept(t.id, "the environment is the right place for it");
    assert.equal(after.status, "todo", "not closed while its commit is in no PR");
    assert.equal(after.outcome, null);
    assert.match(after.handoff, /hand back with `radar done` \(no --outcome\)/);
    assert.match(after.handoff, /go out as a pull request/);
    assert.equal(doneEvents(sim, t.id).n, 0);

    assert.deepEqual(await sim.tick(), [t.id]);
    const second = commitAndHandBack(sim, t.id, "", null);
    assert.equal(second.r.done, "pending", "the hand-back goes through the gate");
    await runEnds(sim, t.id, second.epoch, second.slot.path);
    // The gate passed; this repo has no git host to open the PR on, so it waits in review, saying so.
    assert.equal(sim.count("gate"), 1);
    assert.equal(sim.get(t.id).status, "review");
    assert.match(sim.get(t.id).handoff, /No PR: .*git host/);

    // Nothing else closes it as done while its commit hasn't shipped: not the lead, not the person, unless they say
    // where it went.
    assert.throws(
      () => setStatus(sim.db, "agent:lead", t.id, "done"),
      (e: Error) => e instanceof TicketError && /haven't shipped/.test(e.message),
    );
    setStatus(sim.db, "human:sim", t.id, "done", { unshipped: "pushed and opened by hand on the host" });
    assert.equal(sim.get(t.id).status, "done");

    // A worker that hands its committed work straight to done (`radar done --status done`, as a script role might) goes
    // through the gate too, the same as a plain hand-back.
    const s = sim.ticket("Web: retry a failed card payment once");
    assert.deepEqual(await sim.tick(), [s.id]);
    const own = commitAndHandBack(sim, s.id, "payment-retry.ts", null, "done");
    assert.equal(own.r.done, "pending", "straight to done with unshipped commits is a hand-back through the gate");
    await runEnds(sim, s.id, own.epoch, own.slot.path);
    assert.equal(sim.get(s.id).status, "review");
    assert.equal(doneEvents(sim, s.id).n, 0);

    // The person's inbox decides an old proposal the same way: a done there doesn't close it with its PR unopened.
    const u = sim.ticket("Dashboard: export the orders table as CSV");
    assert.deepEqual(await sim.tick(), [u.id]);
    commitAndHandBack(sim, u.id, "orders-csv.ts", "already-done");
    sim.advance("25h");
    await sim.tick();
    const ctx = { db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: sim.c.log, actor: "human:sim via ui" as const };
    const item = inboxItems(ctx).find((i) => i.id === u.id);
    assert.ok(item, "a day on, the proposal is the person's too");
    const done = item.actions.find((a) => a.key === "a");
    assert.ok(done);
    done.run(ctx);
    assert.equal(sim.get(u.id).status, "todo", "back for review, not closed");
  },
} satisfies Incident;
