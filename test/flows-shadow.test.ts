// The development loop in shadow (docs/plans/workflow-language.md, phase 3): the development workflow shipped once and
// checked; its nodes refused anywhere else and never started; each decision the loop's code makes answered by the live
// version's params and kept; a changed limit shows where it would have decided differently, while the code's choice
// stays the same.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { DEVELOPMENT, DEVELOPMENT_DOC } from "../src/flows/nodes/development.ts";
import { startRun } from "../src/flows/run.ts";
import { shadowReport, shadowText, shipDevelopment } from "../src/flows/shadow.ts";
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

test("the development workflow ships once, checks clean, starts from nothing, and its nodes stay in it", () => {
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
    (e: Error) => e instanceof Error && /belong in the development workflow/.test(e.message),
  );
});

test("each decision the code makes is answered by the live development workflow; a changed limit shows where it differs", () => {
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
  assert.match(shadowText(r, 14), /6 decisions, 2 where the development workflow would have chosen differently/);
  assert.equal(LOOP_DEFAULTS.gate.rounds, 2);
});
