// The development loop on the graph (docs/plans/workflow-language.md, phases 3 and 6): every development ticket's loop
// is a run of its development workflow; the run's nodes act on its hand-backs through Radar's steps (Radar's checks,
// the review gate, delivering, landing); a changed param changes what the next ticket does, and each decision is kept;
// a ticket in flight with no run is taken up where it is; a run starts again by hand; a hand-back no run can take waits
// in review unchecked.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { handBack } from "../src/conductor/handback.ts";
import { gateReviewers } from "../src/conductor/worker.ts";
import { LocalWorkerApi } from "../src/conductor/worker-api.ts";
import { eventsOf } from "../src/data/queries/tickets.ts";
import * as execs from "../src/flows/data/wf-execs.ts";
import * as loops from "../src/flows/data/wf-loops.ts";
import * as runs from "../src/flows/data/wf-runs.ts";
import { dryRun, dryRunText } from "../src/flows/dry-run.ts";
import { loopPass, restartLoop } from "../src/flows/loop.ts";
import { DEVELOPMENT } from "../src/flows/nodes/development.ts";
import { numbersOf } from "../src/flows/numbers.ts";
import { editWorkflow, liveVersion, saveWorkflow } from "../src/flows/store.ts";
import { NO_USAGE } from "../src/harness/harness.ts";
import { slotOfTicket } from "../src/pool/pool.ts";
import { openFindings, type Raw, setOutcome } from "../src/review/gate.ts";
import { assignToRun, patchTicket } from "../src/tasks/tickets.ts";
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
 *  given reviewers' findings (none: a pass), or with `review` in their place. */
async function handsBack(s: Sim, id: string, findings: Raw[] = [], file = "cart.ts", review?: () => { source: string; findings: Raw[] }[]) {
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
    review: review ?? (() => [{ source: "claude/subscription/opus", findings }]),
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
  assert.equal(loops.get(s.db, t.id)?.workflow, DEVELOPMENT, "a new ticket's loop runs the development workflow");
  assert.equal(liveVersion(s.db, DEVELOPMENT)?.version, 1, "the development workflow shipped with the first pass");

  await handsBack(s, t.id, [bug(3)]);
  assert.equal(s.get(t.id).status, "in_progress", "blocked: still its run's, back for a round");
  assert.equal(s.get(t.id).claimed_by, null, "no worker on it between rounds");
  assert.equal(s.get(t.id).wants_worker, 1, "its run asks for the round's worker");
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

const decided = (s: Sim, id: string) =>
  eventsOf(s.db, id, 1000)
    .filter((e) => e.kind === "loop_decided")
    .map((e) => JSON.parse(e.payload) as { at: string; chose: string; node?: string; facts: unknown });

test("a changed limit changes what the next ticket does, and the decision is kept with what it was decided on", async () => {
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
  const gate = decided(s, t.id).find((d) => d.at === "gate");
  assert.ok(gate, "the gate's decision is kept");
  assert.equal(gate.chose, "step-back");
  assert.equal(gate.node, "review");
  assert.deepEqual(gate.facts, { blockedBefore: 0, back: false });
});

test("a ticket in flight with no run is taken up where it is: its hand-back starts one", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  g(s.w.clone, "branch", TRUNK, "main");
  const t = await localTicket(s, "Cart: an older ticket");
  assert.deepEqual(await s.tick(), [t.id]);
  // As a ticket claimed before the loop ran on the graph: no loop of its own yet.
  loops.table.removeWhere(s.db, { ticket: t.id });
  await handsBack(s, t.id);
  assert.equal(s.get(t.id).status, "done", "checked, reviewed and landed by a run started at its hand-back");
  const row = loops.get(s.db, t.id);
  assert.equal(runs.get(s.db, row?.run as string)?.ended_by, "landed");
});

test("a run starts again by hand from where its ticket is; a hand-back no run can take waits in review unchecked", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  g(s.w.clone, "branch", TRUNK, "main");
  const t = await localTicket(s, "Cart: show the empty state");
  assert.deepEqual(await s.tick(), [t.id]);
  await handsBack(s, t.id, [bug(5)]);
  const run = loops.get(s.db, t.id)?.run as string;
  assert.equal(runs.get(s.db, run)?.status, "running", "waiting for the round's hand-back");

  const next = restartLoop({ db: s.db, home: s.w.home, wc: s.wc }, t.id, "human:sam");
  assert.equal(runs.get(s.db, run)?.status, "stopped");
  assert.ok(next && next.id !== run, "a new run");
  assert.equal(loops.get(s.db, t.id)?.run, next?.id);

  // The development workflow can't run a loop now (it doesn't start from core/ticket-ready): the hand-back waits.
  const broken = structuredClone(liveVersion(s.db, DEVELOPMENT)?.doc);
  if (!broken) throw new Error("no development workflow");
  broken.nodes = { note: { type: "core/text@1", params: { template: "nothing here yet" } } as never };
  broken.ends = { done: ["note.done"] };
  const was = Object.keys(liveVersion(s.db, DEVELOPMENT)?.doc.nodes ?? {});
  const inner = ["ticket", "work", "checks", "review", "deliver", "land", "watch", "decide", "round", "fix"];
  const scoped = ["round-work", "round-checks", "round-review", "push"];
  saveWorkflow(s.db, s.w.home, "human:sam", DEVELOPMENT, broken, { why: "only the trigger", removes: [...was, ...inner, ...scoped] });
  restartLoop({ db: s.db, home: s.w.home, wc: s.wc }, t.id, "human:sam");
  assert.deepEqual(await s.tick(), [t.id]);
  await handsBack(s, t.id);
  assert.equal(s.get(t.id).status, "review", "nothing checked it, so nothing delivered it");
  assert.match(s.get(t.id).handoff ?? "", /## Not checked, reviewed or delivered/);
  assert.ok(
    eventsOf(s.db, t.id, 1000).some((e) => e.kind === "loop_unsettled"),
    "the lead hears",
  );
});

test("a review cut off with its process leaves no run stuck: the next hand-back goes round again from there", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  g(s.w.clone, "branch", TRUNK, "main");
  const t = await localTicket(s, "Cart: keep the coupon on reload");
  assert.deepEqual(await s.tick(), [t.id]);
  // The hub's process dies inside the review (the machine slept, and its reviewer never came back): nothing it would
  // have written after that moment happened.
  await handsBack(s, t.id, [], "cart.ts", () => {
    s.db.exec("SAVEPOINT died");
    throw new Error("spawnSync claude ETIMEDOUT");
  });
  s.db.exec("ROLLBACK TO died");
  s.db.exec("RELEASE died");
  const run = loops.get(s.db, t.id)?.run as string;
  assert.equal(execs.ofRun(s.db, run).find((e) => e.node === "review")?.status, "running", "its review was left running");

  // Its claim runs out, and the next worker hands the same work back.
  s.silent.add(t.id);
  s.advance(s.wc.cfg.leaseMs + 60_000);
  assert.deepEqual(await s.nextStart("2h"), [t.id]);
  s.silent.delete(t.id);
  await handsBack(s, t.id);
  assert.ok(!eventsOf(s.db, t.id, 1000).some((e) => e.kind === "loop_unsettled"), "its run took the hand-back");
  assert.equal(s.get(t.id).status, "done", "checked, reviewed and landed");
  assert.equal(loops.get(s.db, t.id)?.run, run, "by the same run");
  assert.deepEqual(path(s, run).slice(-6), ["review.lost", "work.done", "checks.passed", "review.pass", "deliver.local", "land.landed"]);
});

test("a repo's workflow picks its development workflow; default goes back to the shipped one", async () => {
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

  // `default` puts the repo back on the shipped development workflow for the next ticket.
  setWorkflow(s.db, s.w.home, "human:sam", "shop", { loop: { development: null } }, "back to the shipped loop");
  const u = await localTicket(s, "Cart: show the empty state");
  assert.ok((await s.tick()).includes(u.id), "beside the step-back the strict loop filed");
  assert.equal(loops.get(s.db, u.id)?.workflow, DEVELOPMENT);
  await handsBack(s, u.id);
  assert.equal(s.get(u.id).status, "done");
  assert.equal(runs.get(s.db, loops.get(s.db, u.id)?.run as string)?.workflow, DEVELOPMENT);
});

test("a dry run of development on a recorded ticket walks the path its loop took", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  g(s.w.clone, "branch", TRUNK, "main");
  await s.tick();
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

test("a run over with its ticket still in its hands hands the ticket to the person, and the lead hears", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  await s.tick();
  // A development workflow that ends a build before any work, saying nothing of where the ticket goes.
  const live = liveVersion(s.db, DEVELOPMENT);
  const keep = new Set(["ticket", "start", "work"]);
  const doc = {
    ...(live?.doc ?? {}),
    nodes: {
      ticket: { type: "core/ticket-ready@1" },
      start: {
        type: "core/switch@1",
        params: { cases: [{ outcome: "pr", when: "ticket.pr" }], otherwise: "build" },
        after: ["ticket.fired"],
      },
      work: { type: "core/work@1", after: ["start.pr"] },
    },
    ends: { skipped: ["start.build"], done: ["work.done", "work.ended", "work.closed", "work.cancelled"] },
  };
  const removes = Object.keys(live?.doc.nodes ?? {}).filter((id) => !keep.has(id));
  saveWorkflow(s.db, s.w.home, "human:sam", DEVELOPMENT, doc, {
    why: "end builds at once",
    removes: [
      ...removes,
      "checks",
      "review",
      "deliver",
      "land",
      "watch",
      "decide",
      "round",
      "fix",
      "round-work",
      "round-checks",
      "round-review",
      "push",
    ],
  });
  const t = s.ticket("Cart: an empty cart totals zero");
  assignToRun(s.db, "radar", t.id, "the development workflow runs it");
  loopPass({ db: s.db, home: s.w.home, wc: s.wc });
  const row = loops.get(s.db, t.id);
  assert.equal(runs.get(s.db, row?.run as string)?.ended_by, "skipped");
  assert.equal(s.get(t.id).status, "review", "no run holds it now: it's the person's");
  const left = eventsOf(s.db, t.id, 100).find((e) => e.kind === "loop_left");
  assert.ok(left, "the lead hears its run let go of it");
  const moved = eventsOf(s.db, t.id, 100).find((e) => e.kind === "status" && JSON.parse(e.payload).to === "review");
  assert.equal(JSON.parse(moved?.payload ?? "{}").run, row?.run, "the move names the run");
});
