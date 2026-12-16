// Flows (src/flows/) and work types (src/prs/work-types.ts), driven through the real tickets, hand-back, PR follower
// and conductor by the simulator: a run's steps follow each other by the state each ends in (a ticket's, its PR's, a
// result its worker reports); flows run flows and hand back their ends; a run that can't go on stops as stuck and
// says why; a loop stops at maxSteps; tickets are queued as whoever started the run, so autonomy holds; and what a flow
// or a workflow's rule may say is checked against the work types.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import * as runs from "../src/flows/data/flow-runs.ts";
import * as steps from "../src/flows/data/flow-steps.ts";
import { advanceFlows, resultOf, startRun, stopRun } from "../src/flows/engine.ts";
import { type FlowBody, FlowError, getFlow, removeFlow, setFlow } from "../src/flows/flows.ts";
import { FLOWS_INVARIANTS } from "../src/flows/invariants.ts";
import { loadModules } from "../src/lib/modules.ts";
import { nowMs } from "../src/lib/time.ts";
import { statesOf } from "../src/prs/work-types.ts";
import { finish } from "../src/tasks/finish.ts";
import { chooseRole } from "../src/tasks/stage-roles.ts";
import { claim, getTicket, setStatus } from "../src/tasks/tickets.ts";
import { setWorkflow } from "../src/workflows/workflows.ts";
import { Sim } from "./sim.ts";

const ME = "human:sam";
const LEAD = "agent:lead";
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
  loadModules(MODULES);
});

const TRIAGE: FlowBody = {
  title: "A report, triaged and fixed",
  about: "",
  start: "triage",
  steps: {
    triage: {
      ticket: { title: "Triage: {title}", repo: null, brief: "Read the report and decide." },
      results: ["bug", "noise"],
      on: { bug: "fix", noise: "end:dropped", "handed-back": "end:unclear", cancelled: "end:dropped" },
    },
    fix: { ticket: { title: "Fix: {title}", repo: "clone" }, on: { done: "end:fixed", cancelled: "end:dropped" } },
  },
};

/** The ticket a run's current step filed. */
const stepTicket = (s: Sim, run: string) => {
  const id = steps.current(s.db, run)?.ticket;
  assert.ok(id, `run ${run} is on a ticket step`);
  return getTicket(s.db, id);
};
/** A worker runs the ticket and hands back with this handoff, as `radar done --handoff` does. */
const handBack = (s: Sim, id: string, handoff: string) => {
  claim(s.db, "conductor", id, `sim-${id}`, 3_600_000);
  finish(s.wc, `agent:worker-${id}`, id, s.get(id).claim_epoch, "review", { handoff });
};

test("a run's steps follow each other by state: a result its worker reports, then the ticket done", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const s = sim;
  setFlow(s.db, s.w.home, ME, "triage-fix", TRIAGE, "reports go through triage first");
  const run = startRun(s.db, ME, "triage-fix", { title: "login page 500s", brief: "From support.", repo: "clone" });
  const triage = stepTicket(s, run.id);
  assert.equal(triage?.title, "Triage: login page 500s");
  assert.equal(triage?.repo, null, "the step's own repo (none) wins over the run's");
  assert.equal(triage?.status, "todo");
  assert.ok(triage?.labels.includes("flow:triage-fix"));
  assert.match(triage?.brief ?? "", /Read the report and decide\.[\s\S]*From support\.[\s\S]*Result: <bug \| noise>/);

  // Nothing moves while the ticket runs.
  assert.equal(advanceFlows(s.db), 0);
  handBack(s, triage?.id as string, "A null session in the auth middleware.\n\nResult: bug");
  assert.equal(advanceFlows(s.db), 1);
  assert.equal(s.get(triage?.id as string).status, "done", "research the flow took onward doesn't wait for a review");
  const fix = stepTicket(s, run.id);
  assert.equal(fix?.title, "Fix: login page 500s");
  assert.equal(fix?.repo, "clone");
  assert.match(fix?.brief ?? "", /The step before, triage \(rd-[a-z0-9]+\), handed on:\s+A null session in the auth middleware/);

  setStatus(s.db, ME, fix?.id as string, "done", { reason: "merged" });
  advanceFlows(s.db);
  const ended = runs.get(s.db, run.id);
  assert.deepEqual([ended?.status, ended?.exit], ["ended", "fixed"]);
  assert.deepEqual(
    steps.ofRun(s.db, run.id).map((x) => [x.step, x.left_on, x.next]),
    [
      ["triage", "bug", "fix"],
      ["fix", "done", "end:fixed"],
    ],
  );
  assert.equal(s.count("flow_ended"), 1);
});

test("exits are tried in the order written: no result reported takes the next exit that holds", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const s = sim;
  setFlow(s.db, s.w.home, ME, "triage-fix", TRIAGE, "x");
  const run = startRun(s.db, ME, "triage-fix", { title: "odd report", repo: "clone" });
  handBack(s, stepTicket(s, run.id)?.id as string, "Couldn't reproduce it. Result: maybe");
  advanceFlows(s.db);
  assert.equal(runs.get(s.db, run.id)?.exit, "unclear", "a result that isn't the step's doesn't count");
  assert.equal(resultOf("Done.\n**Result:** `noise`", ["bug", "noise"]), "noise");
  assert.equal(resultOf("Result: bug\nResult: noise", ["bug", "noise"]), "noise", "the last line that names one");
});

test("a flow runs another and leaves by the end it reached; one that can't go on is stuck, with why", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const s = sim;
  setFlow(
    s.db,
    s.w.home,
    ME,
    "build-it",
    { title: "Build", about: "", start: "build", steps: { build: { ticket: { title: "Build {title}" }, on: { done: "end:built" } } } },
    "x",
  );
  setFlow(
    s.db,
    s.w.home,
    ME,
    "ship",
    {
      title: "Ship",
      about: "",
      start: "make",
      steps: {
        make: { flow: "build-it", on: { built: "end:shipped", stuck: "end:failed" } },
      },
    },
    "x",
  );
  const run = startRun(s.db, ME, "ship", { title: "the export button", repo: "clone" });
  const child = runs.get(s.db, steps.current(s.db, run.id)?.child as string);
  assert.equal(child?.flow, "build-it");
  const t = stepTicket(s, child?.id as string);
  assert.equal(t?.title, "Build the export button", "the inner run carries the run's title and repo");
  // The inner step's ticket is cancelled: build-it has no exit for that, so its run is stuck, and ship leaves on stuck.
  setStatus(s.db, ME, t?.id as string, "cancelled", { reason: "not wanted" });
  advanceFlows(s.db);
  assert.equal(runs.get(s.db, child?.id as string)?.status, "stuck");
  assert.match(runs.get(s.db, child?.id as string)?.why ?? "", /build ended cancelled .* has no exit for that/);
  assert.deepEqual([runs.get(s.db, run.id)?.status, runs.get(s.db, run.id)?.exit], ["ended", "failed"]);
  assert.equal(s.count("flow_stuck"), 1);
});

test("a loop stops at maxSteps, stuck; stopping a run leaves its ticket as it is", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const s = sim;
  setFlow(
    s.db,
    s.w.home,
    ME,
    "again",
    {
      title: "Again",
      about: "",
      start: "try",
      maxSteps: 2,
      steps: { try: { ticket: { title: "Try {title}" }, on: { done: "try", cancelled: "end:gave-up" } } },
    },
    "x",
  );
  const run = startRun(s.db, ME, "again", { title: "it", repo: "clone" });
  for (let i = 0; i < 2; i++) {
    setStatus(s.db, ME, stepTicket(s, run.id)?.id as string, "done", { reason: "x" });
    advanceFlows(s.db);
  }
  assert.equal(runs.get(s.db, run.id)?.status, "stuck");
  assert.match(runs.get(s.db, run.id)?.why ?? "", /entered 2 steps, its most \(maxSteps 2\)/);

  const other = startRun(s.db, ME, "again", { title: "that", repo: "clone" });
  const t = stepTicket(s, other.id);
  assert.throws(() => stopRun(s.db, "agent:worker-rd-1", other.id, "x"), FlowError);
  stopRun(s.db, ME, other.id, "not needed");
  assert.equal(runs.get(s.db, other.id)?.status, "stopped");
  assert.equal(s.get(t?.id as string).status, "todo");
});

test("a run's tickets are queued as whoever started it: the lead's wait for the person at autonomy 1", async () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z", autonomy: 1 });
  const s = sim;
  setFlow(
    s.db,
    s.w.home,
    LEAD,
    "one",
    { title: "One", about: "", start: "a", steps: { a: { ticket: { title: "Do {title}" }, on: { done: "end:done" } } } },
    "x",
  );
  const byLead = stepTicket(s, startRun(s.db, LEAD, "one", { title: "a thing", repo: "clone" }).id);
  assert.equal(byLead?.created_by, LEAD);
  assert.deepEqual(await s.tick(), [], "the lead queued it, so it waits for the person's yes");
  const byMe = stepTicket(s, startRun(s.db, ME, "one", { title: "my thing", repo: "clone" }).id);
  assert.deepEqual(await s.tick(), [byMe?.id]);
  assert.throws(() => startRun(s.db, "agent:worker-rd-1", "one", { title: "x" }), /the lead's and the person's/);
});

test("what a flow may say is checked: real steps and states, ends, no flow that runs itself", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const s = sim;
  const set = (b: Partial<FlowBody>, name = "x") =>
    setFlow(s.db, s.w.home, ME, name, { title: "X", about: "", start: "a", steps: {}, ...b } as FlowBody, "why");
  const one = (on: Record<string, string>, extra = {}) => ({ a: { ticket: { title: "A" }, on, ...extra } });
  assert.throws(() => set({ steps: one({ merged: "end:ok", finished: "end:ok" }) }), /never in state finished \(it can be parked, queued/);
  assert.throws(() => set({ steps: one({ done: "b" }) }), /goes to b, which isn't a step/);
  assert.throws(() => set({ steps: one({ done: "a" }) }), /no exit reaches an end/);
  assert.throws(() => set({ start: "b", steps: one({ done: "end:ok" }) }), /starts at b, which isn't one of its steps/);
  assert.throws(
    () => set({ steps: { ...one({ done: "end:ok" }), b: { ticket: { title: "B" }, on: { done: "end:ok" } } } }),
    /no exit leads to b/,
  );
  assert.throws(() => set({ steps: one({ done: "end:ok" }, { results: ["done"] }) }), /done is already a state/);
  assert.throws(() => set({ steps: { a: { ticket: { title: "A", role: "nobody" }, on: { done: "end:ok" } } } }), /no role nobody/);
  assert.throws(() => set({ steps: { a: { ticket: { title: "A", stage: "pr-round" }, on: { done: "end:ok" } } } }), /Radar's own/);
  assert.throws(() => setFlow(s.db, s.w.home, "agent:worker-rd-1", "x", TRIAGE, "why"), /the lead's and the person's/);
  set({ steps: one({ done: "end:ok" }) }, "y");
  set({ steps: { a: { flow: "y", on: { ok: "end:ok" } } } }, "z");
  assert.throws(() => set({ steps: { a: { flow: "z", on: { ok: "end:ok" } } } }, "y"), /it would run itself: y → z → y/);
  assert.throws(
    () => set({ steps: { a: { flow: "y", on: { built: "end:ok" } } } }, "w"),
    /never in state built \(it can be ok, stuck, stopped\)/,
  );
  assert.throws(() => removeFlow(s.db, ME, "y", "x"), /z runs y: change them first/);
  assert.equal(getFlow(s.db, "y")?.version, 1);
});

test("work types: a ticket's and its PR's states, and a workflow rule that routes a PR round by them", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const s = sim;
  setWorkflow(
    s.db,
    s.w.home,
    LEAD,
    "prs",
    { stages: { "pr-round": [{ role: "coder", when: { state: ["conflict", "behind"] } }, { role: "shepherd" }] } },
    "a conflict only needs a rebase",
  );
  assert.throws(
    () =>
      setWorkflow(
        s.db,
        s.w.home,
        LEAD,
        "bad",
        { stages: { build: [{ role: "coder", when: { state: ["conflict"] } }, { role: "coder" }] } },
        "x",
      ),
    /build: its work is never in state conflict/,
  );
  const opener = (id: string) => ({ id, author: "sam", body: "Rename this", url: "", at: "", trusted: true });
  s.pr(180, { mergeable: "CONFLICTING", mergeState: "DIRTY" });
  s.pr(181, { threads: [{ id: "T1", path: "a.ts", line: 3, isResolved: false, isOutdated: false, comments: [opener("C1")] }] });
  s.sync();
  const t180 = s.prTicket(180) as string;
  const t181 = s.prTicket(181) as string;
  assert.ok(statesOf(s.db, t180).includes("conflict"));
  assert.ok(statesOf(s.db, t181).includes("threads"));
  assert.ok(!statesOf(s.db, t181).includes("conflict"));
  const role = (id: string) => chooseRole({ db: s.db, home: s.w.home }, { ticket: s.get(id) }).role;
  assert.equal(role(t180), "coder");
  assert.equal(role(t181), "shepherd");
});

test("invariant flow-moves: a run never waits on a step whose ticket is over", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const s = sim;
  setFlow(s.db, s.w.home, ME, "triage-fix", TRIAGE, "x");
  const run = startRun(s.db, ME, "triage-fix", { title: "a report", repo: "clone" });
  setStatus(s.db, ME, stepTicket(s, run.id)?.id as string, "cancelled", { reason: "dup" });
  const check = () => (FLOWS_INVARIANTS[0] as (typeof FLOWS_INVARIANTS)[number]).check(s.db, 0);
  assert.deepEqual(check(), [], "within its grace");
  s.advance("20m");
  assert.match(check()[0]?.what ?? "", /still on triage, whose ticket rd-[a-z0-9]+ was cancelled 20 min ago/);
  advanceFlows(s.db);
  assert.deepEqual(check(), []);
  assert.equal(runs.get(s.db, run.id)?.exit, "dropped");
  assert.ok(nowMs() > run.started_at);
});
