// The development loop in shadow (docs/plans/workflow-language.md, phase 3): the development workflow shipped once and
// checked; its nodes refused anywhere else and never started; each decision the loop's code makes answered by the live
// version's params and kept; a changed limit shows where it would have decided differently, while the code's choice
// stays the same.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { dryRun } from "../src/flows/dry-run.ts";
import { DEVELOPMENT, DEVELOPMENT_DOC } from "../src/flows/nodes/development.ts";
import { startRun } from "../src/flows/run.ts";
import { shadowByNode, shadowNodesText, shadowReport, shadowText, shipDevelopment } from "../src/flows/shadow.ts";
import { checkDoc, editWorkflow, liveVersion, saveWorkflow } from "../src/flows/store.ts";
import { loadModules } from "../src/lib/modules.ts";
import { FORMAT } from "../src/lib/workflow-doc.ts";
import { decide, LOOP_DEFAULTS } from "../src/tasks/loop.ts";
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
const shadows = (s: Sim) =>
  (
    s.db.prepare("SELECT ticket, payload FROM events WHERE kind = 'loop_shadow' ORDER BY seq").all() as {
      ticket: string;
      payload: string;
    }[]
  ).map((r) => ({
    ticket: r.ticket,
    ...(JSON.parse(r.payload) as { at: string; chose: string; graph: string | null; same: boolean; version: number }),
  }));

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

test("each decision the code makes is answered by the live development workflow beside it; a changed limit shows where it differs", () => {
  const s = fresh();
  assert.equal(decide(s.db, "gate", "rd-a", { blockedBefore: 2, back: false }), "step-back");
  assert.equal(shadows(s).length, 0, "no development workflow yet: nothing to compare");
  shipDevelopment(s.db, s.w.home);
  assert.equal(decide(s.db, "gate", "rd-a", { blockedBefore: 2, back: false }), "step-back");
  assert.equal(decide(s.db, "step-back", "rd-b", { findingRounds: 0, checkRounds: 1, rounds: 3 }), "budget");
  assert.equal(decide(s.db, "checks", "rd-c", { misses: 1 }), "retry");
  assert.equal(decide(s.db, "land", "rd-d", { rounds: 2 }), "stop");
  assert.ok(shadows(s).every((x) => x.same && x.version === 1));

  editWorkflow(
    s.db,
    s.w.home,
    ME,
    DEVELOPMENT,
    [
      { op: "set", path: "review.params.rounds", value: 3 },
      { op: "set", path: "decide.params.rounds", value: 5 },
    ],
    { why: "more room before a step-back" },
  );
  assert.equal(decide(s.db, "gate", "rd-a", { blockedBefore: 2, back: false }), "step-back", "the code still decides with today's limits");
  assert.equal(decide(s.db, "step-back", "rd-b", { findingRounds: 0, checkRounds: 0, rounds: 3 }), "budget");
  const [gate, pr] = shadows(s).slice(-2);
  assert.deepEqual([gate?.chose, gate?.graph, gate?.same, gate?.version], ["step-back", "round", false, 2]);
  assert.deepEqual([pr?.chose, pr?.graph, pr?.same], ["budget", "round", false]);

  const r = shadowReport(s.db, 0);
  assert.deepEqual([r.decisions, r.differ], [6, 2]);
  assert.equal(r.by.find((x) => x.at === "gate")?.differ, 1);
  assert.equal(r.differences[0]?.ticket, "rd-b", "newest first");
  assert.equal(r.graph, 0, "the code made all six");
  assert.match(shadowText(r, 14), /6 decisions \(6 by the code, the development workflow answering beside\), 2 where the two differ/);
  assert.equal(LOOP_DEFAULTS.gate.rounds, 2);
});

test("a limit the person's settings change (stepBackSkip) is the one the workflow compares with, until its node sets its own", () => {
  const s = fresh();
  shipDevelopment(s.db, s.w.home);
  const held = { findingRounds: 0, checkRounds: 2, rounds: 4, labels: ["blocked-upstream"] };
  assert.equal(decide(s.db, "step-back", "rd-b", held, { skip: ["blocked-upstream"] }), "round", "the label holds the step-back");
  assert.equal(decide(s.db, "step-back", "rd-c", held), "check-failing", "without the setting it doesn't");
  assert.deepEqual(
    shadows(s).map((x) => [x.chose, x.graph, x.same]),
    [
      ["round", "round", true],
      ["check-failing", "check-failing", true],
    ],
    "a node that doesn't set skip agrees with the code either way",
  );
  editWorkflow(s.db, s.w.home, ME, DEVELOPMENT, [{ op: "set", path: "decide.params.skip", value: [] }], { why: "try it without" });
  decide(s.db, "step-back", "rd-d", held, { skip: ["blocked-upstream"] });
  const last = shadows(s).at(-1);
  assert.deepEqual([last?.chose, last?.graph, last?.same], ["round", "check-failing", false], "its own skip shows the difference");
});

test("a decision asked again with nothing new is kept once; the report lists each, and the numbers count them per node", () => {
  const s = fresh();
  shipDevelopment(s.db, s.w.home);
  // Each read of a PR asks again: the same facts, the same answers.
  for (let i = 0; i < 5; i++) decide(s.db, "step-back", "rd-b", { findingRounds: 0, checkRounds: 0, rounds: 1 });
  decide(s.db, "step-back", "rd-b", { findingRounds: 0, checkRounds: 0, rounds: 2 });
  decide(s.db, "step-back", "rd-c", { findingRounds: 0, checkRounds: 0, rounds: 1 });
  decide(s.db, "checks", "rd-d", { misses: 1 });
  assert.equal(shadows(s).length, 4, "one per new set of facts, per ticket");
  const r = shadowReport(s.db, 0);
  assert.equal(r.decisions, 4);
  assert.deepEqual(
    r.all.map((d) => [d.ticket, d.at, d.node, d.chose, d.graph]),
    [
      ["rd-b", "step-back", "decide", "round", "round"],
      ["rd-b", "step-back", "decide", "round", "round"],
      ["rd-c", "step-back", "decide", "round", "round"],
      ["rd-d", "checks", "checks", "retry", "retry"],
    ],
  );
  const nodes = shadowByNode(r);
  assert.deepEqual(
    nodes.map((n) => [n.node, n.decisions, n.graph]),
    [
      ["decide", 3, { round: 3 }],
      ["checks", 1, { retry: 1 }],
    ],
  );
  assert.match(shadowNodesText(nodes, 30), /decide\s+3 decided {2}round 3/);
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
