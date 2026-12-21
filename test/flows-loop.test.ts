// The development loop on the graph (docs/plans/workflow-language.md, phase 3): a new ticket's loop is a run of its
// development workflow; the run's nodes act on its hand-backs through the code's own steps (Radar's checks, the review
// gate, delivering, landing); a changed param changes what the next ticket does; the code's rule answers beside every
// decision; and flipping a ticket back to the code mid-flight leaves it where it is for the code to go on.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { handBack } from "../src/conductor/handback.ts";
import { gateReviewers } from "../src/conductor/worker.ts";
import { LocalWorkerApi } from "../src/conductor/worker-api.ts";
import * as execs from "../src/flows/data/wf-execs.ts";
import * as loops from "../src/flows/data/wf-loops.ts";
import * as runs from "../src/flows/data/wf-runs.ts";
import { dryRun, dryRunText } from "../src/flows/dry-run.ts";
import { setTicketLoop } from "../src/flows/loop.ts";
import { DEVELOPMENT } from "../src/flows/nodes/development.ts";
import { numbersOf } from "../src/flows/numbers.ts";
import { shadowReport } from "../src/flows/shadow.ts";
import { editWorkflow, liveVersion, saveWorkflow } from "../src/flows/store.ts";
import { NO_USAGE } from "../src/harness/harness.ts";
import { slotOfTicket } from "../src/pool/pool.ts";
import { openFindings, type Raw, setOutcome } from "../src/review/gate.ts";
import { patchTicket } from "../src/tasks/tickets.ts";
import { setWorkflow } from "../src/workflows/workflows.ts";
import { g } from "./helpers.ts";
import { Sim } from "./sim.ts";

const TRUNK = "radar/shop--trunk";
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
});

const bug = (line: number): Raw => ({
  file: "cart.ts",
  line,
  kind: "correctness",
  severity: "important",
  summary: `an empty cart totals NaN (${line})`,
  failure_scenario: "checkout of an empty cart",
});

/** The worker on `id` commits and hands back (`radar done`), then its run ends: the hub settles the hand-back with the
 *  given reviewers' findings (none: a pass). */
async function handsBack(s: Sim, id: string, findings: Raw[] = [], file = "cart.ts") {
  const slot = slotOfTicket(s.db, id);
  assert.ok(slot, `${id} runs in a checkout`);
  writeFileSync(join(slot.path, file), `export const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0); // ${Math.random()}\n`);
  g(slot.path, "add", ".");
  g(slot.path, "commit", "-qm", "fix(cart): total an empty cart as zero");
  const epoch = s.get(id).claim_epoch;
  for (const f of openFindings(s.db, id)) setOutcome(s.db, `agent:worker-${id}`, f.id, "fixed", "zero for an empty cart");
  const r = handBack({ ...s.wc, actor: `agent:worker-${id}` }, id, {
    to: "review",
    outcome: null,
    own: true,
    epoch,
    remote: null,
    remoteFiles: [],
    handoff: "Totals an empty cart as zero.",
  });
  assert.equal(r.done, "pending", `the hand-back goes through the loop: ${JSON.stringify(r)}`);
  const real = gateReviewers.make;
  gateReviewers.make = () => ({
    review: () => [{ source: "claude/subscription/opus", findings }],
    verify: () => ({ verdict: "confirmed", reason: "traced it" }),
  });
  try {
    const api = new LocalWorkerApi(s.wc, id, epoch);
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
      cwd: slot.path,
    };
    const { quick } = await api.ended(end);
    await api.finish({ ...end, quick });
  } finally {
    gateReviewers.make = real;
  }
}

/** A ticket that lands locally on a trunk the lead lands on. */
async function localTicket(s: Sim, title: string) {
  const t = s.ticket(title);
  patchTicket(s.db, "human:sim", t.id, { land: "local", base: TRUNK });
  return t;
}

const path = (s: Sim, run: string) =>
  execs
    .ofRun(s.db, run)
    .filter((e) => e.status === "ended")
    .map((e) => `${e.node}.${e.outcome}`);

test("a new ticket's loop runs on the graph: build, a blocked review's round, a pass, then it lands", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  g(s.w.clone, "branch", TRUNK, "main");
  const t = await localTicket(s, "Cart: total an empty cart as zero");
  assert.deepEqual(await s.tick(), [t.id]);
  assert.equal(loops.get(s.db, t.id)?.mode, "graph", "a new ticket's loop is the graph's");
  assert.equal(liveVersion(s.db, DEVELOPMENT)?.version, 1, "the development workflow shipped with the first pass");

  await handsBack(s, t.id, [bug(3)]);
  assert.equal(s.get(t.id).status, "todo", "blocked: back for a round");
  assert.match(s.get(t.id).handoff ?? "", /an empty cart totals NaN/);
  const row = loops.get(s.db, t.id);
  assert.ok(row?.run, "its run started");
  const run = row.run as string;
  assert.deepEqual(path(s, run), ["ticket.fired", "start.build", "work.done", "checks.passed", "review.round"]);

  assert.deepEqual(await s.tick(), [t.id], "the round starts as any ticket does");
  await handsBack(s, t.id);
  assert.equal(s.get(t.id).status, "done", "passed, then landed by the lead");
  assert.match(g(s.w.clone, "log", "-1", "--format=%s", TRUNK), /total an empty cart as zero/, "on the trunk");
  const r = runs.get(s.db, run);
  assert.equal(r?.status, "ended");
  assert.equal(r?.ended_by, "landed");
  assert.deepEqual(path(s, run).slice(-5), ["work.done", "checks.passed", "review.pass", "deliver.local", "land.landed"]);
  assert.ok(path(s, run).includes("land.landed"), "the land node landed it");

  // The numbers read the loop's run like any other workflow's.
  const n = numbersOf(s.db, DEVELOPMENT, liveVersion(s.db, DEVELOPMENT)?.doc ?? null, { days: 7 });
  assert.equal(n.runs, 1);
  assert.equal(n.ends.landed, 1);
  assert.equal(n.nodes.find((x) => x.node === "review")?.outcomes.round, 1, "the review's round, counted per node");
});

test("a changed limit changes what the next ticket does; the code's rule answers beside, and the shadow shows the difference", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  g(s.w.clone, "branch", TRUNK, "main");
  await s.tick();
  // The review gate steps back on the first blocked review instead of the third.
  editWorkflow(s.db, s.w.home, "human:sam", DEVELOPMENT, [{ op: "set", path: "review.params.rounds", value: 0 }], {
    why: "step back at once on a blocked review",
  });
  const t = await localTicket(s, "Cart: round totals to cents");
  assert.deepEqual(await s.tick(), [t.id]);
  await handsBack(s, t.id, [bug(9)]);
  assert.equal(s.get(t.id).status, "backlog", "it stepped back: parked behind the step-back");
  assert.equal(runs.get(s.db, loops.get(s.db, t.id)?.run as string)?.ended_by, "stepped-back");
  const r = shadowReport(s.db, 0);
  const gate = r.all.find((d) => d.at === "gate" && d.ticket === t.id);
  assert.ok(gate, "the gate's decision is kept");
  assert.equal(gate.runner, "graph");
  assert.equal(gate.graph, "step-back", "what the graph did");
  assert.equal(gate.chose, "round", "what the code's rule would have done");
  assert.equal(r.graph, 1);
  assert.equal(r.differ, 1);
});

test("flipping a ticket back to the code mid-flight stops its run and the code goes on from where it is", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  g(s.w.clone, "branch", TRUNK, "main");
  const t = await localTicket(s, "Cart: show the empty state");
  assert.deepEqual(await s.tick(), [t.id]);
  await handsBack(s, t.id, [bug(5)]);
  const run = loops.get(s.db, t.id)?.run as string;
  assert.equal(runs.get(s.db, run)?.status, "running", "waiting for the round's hand-back");

  setTicketLoop({ db: s.db, home: s.w.home, wc: s.wc }, t.id, "code");
  assert.equal(runs.get(s.db, run)?.status, "stopped");
  assert.equal(loops.get(s.db, t.id)?.mode, "code");

  assert.deepEqual(await s.tick(), [t.id]);
  await handsBack(s, t.id);
  assert.equal(s.get(t.id).status, "done", "the code's steps reviewed and landed it");
  assert.equal(execs.ofRun(s.db, run).filter((e) => e.node === "land").length, 0, "the stopped run did nothing more");
});

test("a ticket claimed before its loop ran on the graph keeps the code, in shadow", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  const t = s.ticket("Cart: an older ticket");
  s.db.prepare("UPDATE tickets SET claim_epoch = 3 WHERE id = ?").run(t.id);
  assert.deepEqual(await s.tick(), [t.id]);
  assert.equal(loops.get(s.db, t.id)?.mode, "shadow");
});

test("a repo's workflow picks who runs its loop and which development workflow; code is one command back", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 2 }));
  g(s.w.clone, "branch", TRUNK, "main");
  await s.tick();
  // A copy of development where the review gate steps back on the first blocked review, for this repo alone.
  const copy = structuredClone(liveVersion(s.db, DEVELOPMENT)?.doc);
  saveWorkflow(s.db, s.w.home, "human:sam", "development-strict", copy, { why: "a stricter loop for the shop" });
  editWorkflow(s.db, s.w.home, "human:sam", "development-strict", [{ op: "set", path: "review.params.rounds", value: 0 }], {
    why: "step back at once",
  });
  setWorkflow(
    s.db,
    s.w.home,
    "human:sam",
    "shop",
    { repos: ["clone"], loop: { development: "development-strict" } },
    "the shop's own loop",
  );
  const t = await localTicket(s, "Cart: round totals to cents");
  assert.deepEqual(await s.tick(), [t.id]);
  assert.equal(loops.get(s.db, t.id)?.workflow, "development-strict");
  await handsBack(s, t.id, [bug(4)]);
  assert.equal(runs.get(s.db, loops.get(s.db, t.id)?.run as string)?.workflow, "development-strict");
  assert.equal(s.get(t.id).status, "backlog", "the strict copy stepped back at once");

  // One command puts the repo's loop back on the code: the next ticket runs the code's steps.
  setWorkflow(s.db, s.w.home, "human:sam", "shop", { loop: { mode: "code" } }, "back to the code for now");
  const u = await localTicket(s, "Cart: show the empty state");
  assert.ok((await s.tick()).includes(u.id), "beside the step-back the strict loop filed");
  assert.equal(loops.get(s.db, u.id)?.mode, "code");
  await handsBack(s, u.id);
  assert.equal(s.get(u.id).status, "done");
  assert.equal(loops.get(s.db, u.id)?.run ?? null, null, "no run: the code did it");
});

test("a dry run of development on a recorded ticket walks the path its loop took, whoever ran it", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  g(s.w.clone, "branch", TRUNK, "main");
  await s.tick();
  setWorkflow(s.db, s.w.home, "human:sam", "shop", { repos: ["clone"], loop: { mode: "shadow" } }, "the code runs it, in shadow");
  const t = await localTicket(s, "Cart: total an empty cart as zero");
  assert.deepEqual(await s.tick(), [t.id]);
  await handsBack(s, t.id, [bug(3)]);
  assert.deepEqual(await s.tick(), [t.id]);
  await handsBack(s, t.id);
  assert.equal(s.get(t.id).status, "done");

  const c = { db: s.db, home: s.w.home };
  const same = dryRun(c, "human:sam", DEVELOPMENT, { ticket: t.id });
  assert.equal(same.ticket?.same, true, same.ticket?.why ?? "");
  assert.equal(same.end, "landed");
  assert.match(dryRunText(same), /walks the path/);

  // A version that steps back on the first blocked review doesn't: the dry run says where it leaves the path.
  editWorkflow(s.db, s.w.home, "human:sam", DEVELOPMENT, [{ op: "set", path: "review.params.rounds", value: 0 }], { why: "stricter" });
  const strict = dryRun(c, "human:sam", DEVELOPMENT, { ticket: t.id });
  assert.equal(strict.ticket?.same, false);
  assert.equal(strict.end, "stepped-back", "the blocked review, decided again with the version's limit, steps back");
  assert.match(dryRunText(strict), /leaves the path .*: review decides step-back where .* chose round/);
});
