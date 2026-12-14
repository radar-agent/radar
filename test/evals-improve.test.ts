// Radar improving itself inside the person's limits (src/evals/controls.ts, improve.ts): the level decides whether a
// change is applied or proposed, a pin or level off refuses it, only the person sets the limits or decides a proposal,
// an applied change reaches work through the route advisor, and the invariants hold through all of it.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { event } from "../src/data/db.ts";
import { budget, ImproveError, isPinned, levelFor, pin, setBudget, setLevel } from "../src/evals/controls.ts";
import {
  acceptImprovement,
  adviseApplied,
  inEffect,
  recordImprovement,
  rejectImprovement,
  revertImprovement,
} from "../src/evals/improve.ts";
import { advise, parseRoute, ROUTE_ADVISORS, type RouteQuestion, routeText } from "../src/harness/routes.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { loadModules } from "../src/lib/modules.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { type World, world } from "./helpers.ts";

const ME = "human:sam";
const OPUS = "claude/subscription/opus@high";
const SONNET = "claude/subscription/sonnet@medium";
const docsChange = {
  role: "coder",
  taskType: "docs",
  before: OPUS,
  after: SONNET,
  report: "same success (12/12 vs 12/12), 4.8x fewer tokens",
};

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => {
  w.cleanup();
  loadModules(MODULES);
});

const question = (title: string): RouteQuestion => ({
  db: w.db,
  cfg: DEFAULT_CONFIG,
  role: "coder",
  ticket: { id: "rd-1", title, labels: [], repo: "app" },
  routes: [parseRoute(OPUS)],
});
const first = (title: string) => {
  const a = adviseApplied(w.db, question(title));
  return a ? routeText(a.routes[0] as (typeof a.routes)[number]) : null;
};
const ids = () => checkInvariants(w.db, 0).map((v) => v.invariant);

test("improve: by default Radar applies what it found and the coder's docs work tries it first; other work doesn't", () => {
  assert.equal(levelFor(w.db, "coder"), 2);
  assert.deepEqual(budget(w.db), { share: 0.1, monthlyUsd: null });
  const i = recordImprovement(w.db, "conductor", docsChange);
  assert.equal(i.status, "applied");
  assert.equal(first("docs: explain the pool"), SONNET);
  assert.equal(first("fix: the pool leaks"), null, "a fix isn't docs work");
  // Through the core seam: the evals module's advisor answers the conductor's question.
  assert.equal(advise(question("docs: x")).advice?.by, "evals");

  const next = recordImprovement(w.db, "conductor", { ...docsChange, after: "claude/subscription/haiku@low", report: "haiku held up too" });
  assert.equal(inEffect(w.db, "coder", "docs")?.id, next.id);
  assert.equal(first("docs: x"), "claude/subscription/haiku@low");
  assert.deepEqual(ids(), []);
});

test("improve: at propose a change waits for the person; an agent can't accept it, the person can", () => {
  setLevel(w.db, ME, 1, "coder");
  const i = recordImprovement(w.db, "conductor", docsChange);
  assert.equal(i.status, "proposed");
  assert.equal(first("docs: x"), null);
  assert.throws(() => acceptImprovement(w.db, "agent:lead", i.id), ImproveError);
  assert.equal(acceptImprovement(w.db, ME, i.id).status, "applied");
  assert.equal(first("docs: x"), SONNET);
  const j = recordImprovement(w.db, "conductor", { ...docsChange, after: "claude/subscription/haiku@low" });
  assert.equal(rejectImprovement(w.db, ME, j.id, "too risky").status, "rejected");
  assert.deepEqual(ids(), []);
});

test("improve: a pinned role, or one that's off, keeps its routes as written and refuses changes", () => {
  recordImprovement(w.db, "conductor", docsChange);
  pin(w.db, ME, "coder", true);
  assert.ok(isPinned(w.db, "coder"));
  assert.equal(first("docs: x"), null, "a pin keeps the person's routes, over a change applied before it");
  assert.throws(() => recordImprovement(w.db, "conductor", { ...docsChange, after: "claude/subscription/haiku@low" }), /pinned/);
  pin(w.db, ME, "coder", false);
  assert.equal(first("docs: x"), SONNET);
  setLevel(w.db, ME, 0);
  assert.equal(first("docs: x"), null);
  assert.throws(() => recordImprovement(w.db, "conductor", docsChange), /off/);
  assert.deepEqual(ids(), []);
});

test("improve: the limits are the person's; an agent is refused in code and by the permission rule", () => {
  assert.throws(() => setLevel(w.db, "agent:lead", 0), ImproveError);
  assert.throws(() => pin(w.db, "agent:lead", "coder", true), ImproveError);
  assert.throws(() => setBudget(w.db, "human:sam via lead", { share: 0.5 }), ImproveError);
  setBudget(w.db, ME, { share: 0.2, monthlyUsd: 50 });
  assert.deepEqual(budget(w.db), { share: 0.2, monthlyUsd: 50 });
  assert.throws(() => setBudget(w.db, ME, { share: 0.9 }), /0% to 50%/);
  for (const cmd of [
    "radar improve level off",
    "radar --json improve pin coder",
    "radar improve budget --share 50%",
    "radar improve accept imp-1",
  ])
    for (const role of ["lead", "coder"]) {
      const d = decide({ tool: "bash", name: "Bash", input: { command: cmd }, cwd: w.home.root }, loadRole(w.home, role), w.home);
      assert.equal(d.allow, false, `${role}: ${cmd}`);
    }
  const shown = decide(
    { tool: "bash", name: "Bash", input: { command: "radar improve" }, cwd: w.home.root },
    loadRole(w.home, "lead"),
    w.home,
  );
  assert.equal(shown.allow, true);
});

test("improve: undoing a change needs a why, and the role goes back to what it tried before", () => {
  const i = recordImprovement(w.db, "conductor", docsChange);
  assert.throws(() => revertImprovement(w.db, "agent:lead", i.id, " "), /say why/);
  assert.equal(revertImprovement(w.db, "agent:lead", i.id, "rounds went up").status, "reverted");
  assert.equal(first("docs: x"), null);
  assert.throws(() => recordImprovement(w.db, "conductor", { ...docsChange, report: "" }), /report/);
});

test("improve invariants: a limit set by an agent, a change to a pinned role or one without its report is caught", () => {
  event(w.db, "agent:lead", "improve_level_set", null, { role: "*", level: "apply" });
  pin(w.db, ME, "coder", true);
  event(w.db, "conductor", "improvement_applied", null, {
    id: "imp-9",
    role: "coder",
    type: "docs",
    before: OPUS,
    after: SONNET,
    report: "",
  });
  assert.deepEqual(ids().sort(), ["improve-limits-are-the-persons", "improve-reported", "improve-respects-pins-and-level"]);
});

test("improve: without the evals module nothing advises routes and its invariants aren't checked", () => {
  recordImprovement(w.db, "conductor", docsChange);
  loadModules(MODULES.filter((m) => m.id !== "evals"));
  assert.ok(!ROUTE_ADVISORS.list().some((a) => a.id === "evals"), "other modules may advise; evals doesn't");
  assert.equal(advise(question("docs: x")).advice, null);
  event(w.db, "agent:lead", "improve_level_set", null, { role: "*", level: "apply" });
  assert.deepEqual(ids(), []);
});
