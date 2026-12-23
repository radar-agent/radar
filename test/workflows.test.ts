// Workflows (src/workflows/): which role runs each stage, per stream and repo, as rules tried in order, driven through
// the real conductor and PR follower by the simulator; every change a version that can be put back; who may change
// one and lock it; the most specific workflow first; what a run records and the ledger tags; and stage experiments
// (src/evals/stages.ts): a challenger role on some of a stage's work, a win applied like any improvement.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import * as workersTable from "../src/data/tables/workers.ts";
import { chance, MIN_JUDGED, mayTry, settleExperiments, TUNER } from "../src/evals/experiments.ts";
import { listImprovements } from "../src/evals/improve.ts";
import { tryStage } from "../src/evals/stages.ts";
import { loadModules } from "../src/lib/modules.ts";
import { nowMs } from "../src/lib/time.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { chooseRole } from "../src/tasks/stage-roles.ts";
import { patchTicket } from "../src/tasks/tickets.ts";
import { usageTags } from "../src/usage/ledger.ts";
import { stageNumbers } from "../src/workflows/numbers.ts";
import {
  bindStage,
  getWorkflow,
  removeWorkflow,
  restoreWorkflow,
  setLocked,
  setWorkflow,
  versionsOf,
  WorkflowError,
} from "../src/workflows/workflows.ts";
import { Sim } from "./sim.ts";

const ME = "human:sam";
const LEAD = "agent:lead";
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
  chance.draw = Math.random;
  loadModules(MODULES);
});

const run = (s: Sim, id: string) => {
  const r = s.db.prepare("SELECT role, stage, workflow FROM workers WHERE ticket = ? ORDER BY epoch DESC").get(id) as
    | { role: string; stage: string; workflow: string | null }
    | undefined;
  return r ? { ...r } : undefined;
};

test("a workflow's rules decide a PR round's role in order: a failing check's name, else the next rule", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  setWorkflow(
    sim.db,
    sim.w.home,
    LEAD,
    "fixes",
    { stages: { "pr-round": [{ role: "coder", when: { checks: "^codegen" } }, { role: "shepherd" }] } },
    "a codegen failure only needs the API client regenerated",
  );
  sim.pr(170, { checks: [{ name: "Codegen", state: "fail", url: null }] });
  sim.pr(171, { checks: [{ name: "build", state: "fail", url: null }] });
  sim.sync();
  const chosen = (n: number) => {
    const r = chooseRole(
      { db: sim?.db as never, home: sim?.w.home as never },
      { ticket: sim?.get(sim.prTicket(n) as string), advise: true },
    );
    return [r.role, r.stage, r.workflow];
  };
  assert.deepEqual(chosen(170), ["coder", "pr-round", "fixes@1"]);
  assert.deepEqual(chosen(171), ["shepherd", "pr-round", "fixes@1"]);
  // The check goes green and another fails: the next round's role follows what's failing now.
  sim.advance("20m");
  sim.pr(170, { checks: [{ name: "lint", state: "fail", url: null }], headSha: "bbb222", updatedAt: new Date(sim.now()).toISOString() });
  sim.sync();
  assert.deepEqual(chosen(170), ["shepherd", "pr-round", "fixes@1"]);
});

test("a run records the role, stage and workflow it ran as; the ledger and the numbers read them", async () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  setWorkflow(sim.db, sim.w.home, LEAD, "small", { stages: { build: [{ role: "shepherd" }] } }, "small fixes");
  const t = sim.ticket("fix: typo");
  assert.deepEqual(await sim.tick(), [t.id]);
  assert.deepEqual(run(sim, t.id), { role: "shepherd", stage: "build", workflow: "small@1" });
  // The ledger tags the run's requests with its stage and workflow, so spend reads by either.
  const epoch = sim.get(t.id).claim_epoch;
  const tags = usageTags(sim.db, t.id, epoch);
  assert.deepEqual([tags.role, tags.stage, tags.workflow], ["shepherd", "build", "small@1"]);
  // A gate reviewer's one-shot on the same ticket names its own stage, and no workflow chose it.
  const gate = usageTags(sim.db, t.id, epoch, { role: "code-reviewer", route: null });
  assert.deepEqual([gate.kind, gate.stage, gate.workflow], ["gate", "gate-review", null]);
  sim.advance("10m");
  sim.end(t.id, { done: true });
  const nums = stageNumbers(sim.db, 0, { workflow: "small" });
  assert.deepEqual(
    nums.map((n) => [n.stage, n.role, n.workflow, n.runs, n.back]),
    [["build", "shepherd", "small@1", 1, 1]],
  );
  assert.equal(Math.round(nums[0]?.minutes ?? 0), 10);
});

test("the ticket's own role wins; the most specific workflow goes first; one with no rule for a stage passes it on", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const t = sim.ticket("feat: export");
  const q = (stage: string) => ({ db: sim?.db as never, stage, ticket: sim?.get(t.id) ?? null, repo: "clone", stream: null });
  setWorkflow(sim.db, sim.w.home, ME, "all", { stages: { build: [{ role: "shepherd" }] } }, "everything");
  setWorkflow(sim.db, sim.w.home, ME, "app", { repos: ["clone"], stages: { "pr-round": [{ role: "coder" }] } }, "this repo");
  assert.equal(bindStage(q("build"))?.role, "shepherd", "the repo's workflow has no build rule: the next one's applies");
  assert.equal(bindStage(q("pr-round"))?.workflow, "app@1");
  setWorkflow(sim.db, sim.w.home, ME, "gen", { streams: ["general"], repos: ["clone"], stages: { build: [{ role: "coder" }] } }, "x");
  assert.equal(bindStage(q("build"))?.workflow, "gen@1", "streams and repos named beat repos alone");
  setWorkflow(sim.db, sim.w.home, ME, "gen", { off: true }, "paused");
  assert.equal(bindStage(q("build"))?.workflow, "all@1", "one that's off binds nothing");
  assert.equal(chooseRole({ db: sim.db, home: sim.w.home }, { ticket: sim.get(t.id) }).role, "shepherd");
  patchTicket(sim.db, ME, t.id, { role: "researcher" });
  const own = chooseRole({ db: sim.db, home: sim.w.home }, { ticket: sim.get(t.id) });
  assert.deepEqual([own.role, own.from], ["researcher", "ticket"], "a role the ticket names is the person's or lead's choice");
});

test("clearing a stage and giving it new rules in one change replaces them; clearing nothing is refused", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const { db } = sim;
  const home = sim.w.home;
  setWorkflow(db, home, LEAD, "billing", { stages: { "pr-round": [{ role: "shepherd" }], build: [{ role: "coder" }] } }, "start");
  const w = setWorkflow(db, home, LEAD, "billing", { clear: ["pr-round"], stages: { "pr-round": [{ role: "coder" }] } }, "swap");
  assert.deepEqual(w.stages["pr-round"], [{ role: "coder" }], "the new rules stay");
  assert.deepEqual(w.stages.build, [{ role: "coder" }], "other stages are untouched");
  assert.throws(() => setWorkflow(db, home, LEAD, "billing", { clear: ["gate-review"] }, "tidy"), /no rules for gate-review/);
});

test("every change is a version: history keeps why, restore puts one back, removing keeps them", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const { db } = sim;
  const home = sim.w.home;
  setWorkflow(db, home, LEAD, "billing", { stages: { "pr-round": [{ role: "shepherd" }] } }, "start");
  setWorkflow(db, home, LEAD, "billing", { stages: { "pr-round": [{ role: "coder" }] } }, "cheaper");
  assert.throws(() => setWorkflow(db, home, LEAD, "billing", { stages: { "pr-round": [{ role: "coder" }] } }, "again"), /as it is already/);
  assert.deepEqual(
    versionsOf(db, "billing").map((v) => [v.version, v.why]),
    [
      [2, "cheaper"],
      [1, "start"],
    ],
  );
  const back = restoreWorkflow(db, home, LEAD, "billing", 1, "the rounds got worse");
  assert.equal(back.version, 3);
  assert.deepEqual(back.stages, { "pr-round": [{ role: "shepherd" }] });
  removeWorkflow(db, LEAD, "billing", "not needed");
  assert.equal(getWorkflow(db, "billing"), null);
  assert.equal(restoreWorkflow(db, home, LEAD, "billing", 2, "needed after all").version, 4, "numbers go on from the last");
});

test("what a workflow may say: real stages, roles that fit them, regexes that compile, an always-rule last", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const set = (stages: Record<string, { role: string; when?: { checks?: string } }[]>) =>
    setWorkflow(sim?.db as never, sim?.w.home as never, ME, "x", { stages }, "why");
  assert.throws(() => set({ deploy: [{ role: "coder" }] }), /no stage deploy/);
  assert.throws(() => set({ build: [{ role: "nobody" }] }), /no role nobody/);
  assert.throws(() => set({ "gate-review": [{ role: "coder" }] }), /coder isn't read-only, and gate-review is/);
  assert.throws(() => set({ "pr-review": [{ role: "coder" }] }), /coder commits, and pr-review doesn't/);
  assert.throws(() => set({ "pr-round": [{ role: "coder", when: { checks: "(" } }] }), /isn't a regex/);
  assert.throws(() => set({ "pr-round": [{ role: "coder" }, { role: "shepherd" }] }), /the rules after it never would/);
  assert.throws(() => setWorkflow(sim?.db as never, sim?.w.home as never, ME, "x", { streams: ["nope"] }, "why"), /no stream nope/);
});

test("who changes one: the lead and the person; a worker never; a locked one only the person, and locking is theirs", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const { db } = sim;
  const home = sim.w.home;
  const stages = { "pr-round": [{ role: "coder" }] };
  assert.throws(() => setWorkflow(db, home, "agent:worker-rd-1", "w", { stages }, "why"), WorkflowError);
  setWorkflow(db, home, LEAD, "w", { stages }, "the lead may");
  assert.throws(() => setLocked(db, LEAD, "w", true), /locking a workflow is the person's/);
  setLocked(db, ME, "w", true);
  assert.throws(() => setWorkflow(db, home, LEAD, "w", { stages: { "pr-round": [{ role: "shepherd" }] } }, "x"), /locked/);
  assert.throws(() => removeWorkflow(db, LEAD, "w", "x"), /locked/);
  setWorkflow(db, home, ME, "w", { stages: { "pr-round": [{ role: "shepherd" }] } }, "the person still may");
  const bash = (command: string, role: string, stage: string | null) =>
    decide({ tool: "bash", name: "Bash", input: { command }, cwd: "/tmp" }, loadRole(home, role), home, { stage }).allow;
  assert.equal(bash("radar workflow lock w", "lead", null), false, "the shell rule refuses it to agents too");
  assert.equal(bash("radar workflow set w --stage build=coder --why x", "lead", null), true);
});

test("trunks: the lead, or a worker on a build run whatever its role, moves one", () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const home = sim.w.home;
  const land = (role: string, stage: string | null) =>
    decide(
      { tool: "bash", name: "Bash", input: { command: "radar trunk land-branch feat --onto trunk/x" }, cwd: "/tmp" },
      loadRole(home, role),
      home,
      { stage },
    ).allow;
  assert.equal(land("shepherd", "build"), true, "a workflow's build role");
  assert.equal(land("shepherd", "pr-round"), false);
  assert.equal(land("coder", null), true, "a run with no stage recorded: the build stage's own role");
  assert.equal(land("shepherd", null), false);
});

test("stage experiments: a challenger role runs some of a stage's work, and a win runs the stage from then on", async () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  const s = sim;
  const e = tryStage(s.db, s.w.home, LEAD, { stage: "build", challenger: "shepherd", hypothesis: "builds are small fixes", mayTry });
  assert.equal(e.incumbent, "coder");
  assert.throws(
    () => tryStage(s.db, s.w.home, LEAD, { stage: "gate-review", challenger: "researcher", hypothesis: "x", mayTry }),
    /runs once/,
  );
  // The gate's verifier neither: a one-shot has no hand-back to judge, so the refusal says what to do instead.
  assert.throws(
    () => tryStage(s.db, s.w.home, LEAD, { stage: "gate-verify", challenger: "researcher", hypothesis: "x", mayTry }),
    /no hand-back or failure of its own.*radar usage --by stage/,
  );
  assert.throws(() => tryStage(s.db, s.w.home, "agent:worker-rd-9", { stage: "build", challenger: "shepherd", hypothesis: "x", mayTry }));
  // The tuner working its own ticket runs its commands as that ticket's worker: its run's role lets it start a trial.
  const tune = s.ticket("tune: the planner");
  s.start(tune.id);
  const tuner = `agent:worker-${tune.id}`;
  workersTable.insert(s.db, { ticket: tune.id, epoch: s.get(tune.id).claim_epoch, cwd: s.w.dir, started_at: nowMs(), role: "coder" });
  assert.equal(mayTry(tuner, s.db), false, "a worker of another role may not");
  workersTable.patch(s.db, { ticket: tune.id, epoch: s.get(tune.id).claim_epoch }, { role: TUNER });
  assert.equal(mayTry(tuner, s.db), true, "the tuner's run may");
  const build = async (draw: number, minutes: number, labels: string[] = []) => {
    chance.draw = () => draw;
    const t = s.ticket(`fix: thing ${nowMs()}`);
    if (labels.length) patchTicket(s.db, ME, t.id, { labels });
    assert.deepEqual(await s.tick(), [t.id]);
    s.advance(`${minutes}m`);
    s.end(t.id, { done: true });
    s.advance("1m");
    return run(s, t.id)?.role;
  };
  for (let i = 0; i < MIN_JUDGED; i++) assert.equal(await build(0, 10), "shepherd", "the draw gives it to the challenger");
  for (let i = 0; i < MIN_JUDGED; i++) assert.equal(await build(0.99, 30), "coder");
  const tag = s.db.prepare("SELECT payload FROM events WHERE kind = 'role_advised' LIMIT 1").get() as { payload: string };
  assert.deepEqual(JSON.parse(tag.payload).tag, { experiment: e.id, arm: "challenger" });

  assert.deepEqual(settleExperiments(s.db, nowMs()).won, [e.id]);
  const imp = listImprovements(s.db).find((i) => i.experiment === e.id);
  assert.deepEqual([imp?.kind, imp?.status, imp?.before, imp?.after], ["stage", "applied", "coder", "shepherd"]);
  assert.match(imp?.report ?? "", /A test on build .* of shepherd instead of coder/);
  assert.equal(await build(0.99, 10, ["no-experiment"]), "shepherd", "an applied change reaches all of the stage's work");
});
