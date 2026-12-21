// The development workflow as Radar ships it (docs/plans/workflow-language.md, phases 3 and 6): shipped once and
// checked; its nodes refused anywhere else and never started; and a dry run of it reaches an end.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { eventsOf } from "../src/data/queries/tickets.ts";
import * as runs from "../src/flows/data/wf-runs.ts";
import { shipDevelopment } from "../src/flows/decisions.ts";
import { dryRun } from "../src/flows/dry-run.ts";
import { DEVELOPMENT, DEVELOPMENT_DOC } from "../src/flows/nodes/development.ts";
import { startRun } from "../src/flows/run.ts";
import { checkDoc, liveVersion, saveWorkflow } from "../src/flows/store.ts";
import { loadModules } from "../src/lib/modules.ts";
import { FORMAT } from "../src/lib/workflow-doc.ts";
import { assignToRun } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const ME = "human:sam";
loadModules(MODULES);
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
});
const fresh = () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  return sim;
};
test("the development workflow ships once, checks clean, starts from nothing, and its nodes go elsewhere with a ticket", () => {
  const s = fresh();
  assert.equal(shipDevelopment(s.db, s.w.home), true);
  assert.equal(shipDevelopment(s.db, s.w.home), false, "once");
  assert.equal(liveVersion(s.db, DEVELOPMENT)?.version, 1);
  const problems = checkDoc(s.db, s.w.home, DEVELOPMENT, DEVELOPMENT_DOC);
  assert.deepEqual(problems, [], "no errors and no warnings: every outcome leads somewhere");
  assert.throws(() => startRun({ db: s.db, home: s.w.home, wc: s.wc }, ME, DEVELOPMENT, { title: "x" }), /not by hand/);
  assert.throws(
    () =>
      saveWorkflow(
        s.db,
        s.w.home,
        ME,
        "mine",
        {
          radar: FORMAT,
          title: "x",
          nodes: { start: { type: "core/start@1" }, land: { type: "core/land@1", after: ["start.fired"] } },
          ends: { done: ["land.landed", "land.stop", "land.rebase-round"] },
        },
        { why: "x" },
      ),
    (e: Error) => e instanceof Error && /land: it acts on a ticket/.test(e.message),
  );
  // Given a ticket, a PR's nodes are any workflow's: one that watches a ticket's PR and steps back when asked.
  const watcher = {
    radar: FORMAT,
    title: "Watch a ticket's PR",
    inputs: { ticket: { type: "text", about: "the ticket whose PR to watch" } },
    nodes: {
      start: { type: "core/start@1" },
      watch: { type: "core/pr-watch@1", after: ["start.fired"], inputs: { ticket: { expr: "input.ticket" } } },
      decide: { type: "core/step-back@1", after: ["watch.findings"], inputs: { ticket: { expr: "input.ticket" } } },
    },
    ends: {
      merged: ["watch.merged"],
      closed: ["watch.closed", "watch.handed-back"],
      stepped: ["decide.round", "decide.finding-back", "decide.check-failing", "decide.budget"],
    },
  };
  assert.equal(saveWorkflow(s.db, s.w.home, ME, "pr-watcher", watcher, { why: "x" }).version, 1);
  // The review gate reads a hand-back: it needs a core/work node before it.
  assert.throws(
    () =>
      saveWorkflow(
        s.db,
        s.w.home,
        ME,
        "gate-alone",
        {
          ...watcher,
          nodes: {
            start: { type: "core/start@1" },
            review: { type: "core/gate-review@1", after: ["start.fired"], inputs: { ticket: { expr: "input.ticket" } } },
          },
          ends: { done: ["review.pass", "review.round", "review.step-back", "review.unreviewed", "review.lost"] },
        },
        { why: "x" },
      ),
    (e: Error) => /put a core\/work node before it/.test(e.message),
  );
});

test("the development workflow dry-runs: its decision nodes end by an assumed outcome, or their first", () => {
  const s = fresh();
  shipDevelopment(s.db, s.w.home);
  const c = { db: s.db, home: s.w.home };
  const guessed = dryRun(c, ME, DEVELOPMENT, {});
  assert.equal(guessed.stuck, null, guessed.stuck ?? "");
  assert.ok(guessed.end, "it reaches an end");
  assert.equal(guessed.steps.find((x) => x.node === "checks")?.outcome, "passed");
  const passed = dryRun(c, ME, DEVELOPMENT, { assume: { checks: "passed" } });
  assert.deepEqual(
    passed.steps.filter((x) => x.node === "checks").map((x) => [x.outcome, x.how]),
    [["passed", "assumed"]],
  );
  // Assumed on every pass, move-up sends the work back each time: the path loops, as the loop would.
  const moved = dryRun(c, ME, DEVELOPMENT, { assume: { checks: "move-up" } });
  const at = moved.steps.findIndex((x) => x.node === "checks");
  assert.deepEqual([moved.steps[at]?.outcome, moved.steps[at]?.how, moved.steps[at + 1]?.node], ["move-up", "assumed", "work"]);
});

test("core/ticket-status moves its run's ticket, naming the run, and refuses a move the ticket can't make", async () => {
  const s = fresh();
  await s.tick();
  const doc = {
    radar: FORMAT,
    title: "Hand a ticket to the person",
    inputs: { ticket: { type: "text", about: "the ticket" } },
    nodes: {
      start: { type: "core/start@1" },
      over: {
        type: "core/ticket-status@1",
        params: { status: "review", reason: "over to the person" },
        after: ["start.fired"],
        inputs: { ticket: { expr: "input.ticket" } },
      },
    },
    ends: { set: ["over.set"], refused: ["over.refused"] },
  };
  saveWorkflow(s.db, s.w.home, ME, "hand-over", doc, { why: "x" });
  const ctx = { db: s.db, home: s.w.home, wc: s.wc };
  // A queued ticket can't go to review: refused, and it stays queued.
  const queued = s.ticket("Cart: queued");
  const r1 = startRun(ctx, ME, "hand-over", { title: "x", input: { ticket: queued.id } });
  assert.equal(runs.get(s.db, r1.id)?.ended_by, "refused");
  assert.equal(s.get(queued.id).status, "todo");
  // One a run holds goes where the node says, and the move names the run.
  const held = s.ticket("Cart: held");
  assignToRun(s.db, "radar", held.id, "for the test");
  const r2 = startRun(ctx, ME, "hand-over", { title: "x", input: { ticket: held.id } });
  assert.equal(runs.get(s.db, r2.id)?.ended_by, "set");
  assert.equal(s.get(held.id).status, "review");
  const moved = eventsOf(s.db, held.id, 50).find((e) => e.kind === "status" && JSON.parse(e.payload).to === "review");
  assert.deepEqual(
    { run: JSON.parse(moved?.payload ?? "{}").run, reason: JSON.parse(moved?.payload ?? "{}").reason },
    { run: r2.id, reason: "over to the person" },
  );
});
