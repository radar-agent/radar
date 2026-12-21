// Workflows (src/flows/, src/nodes/, src/lib/expr.ts), driven through the real tickets, hand-back and asks by the
// simulator: the expression language; the checker (what a document may say, with paths and fixes); operations; the
// store (every save checked whole, nodes dropped only by name, a stale base refused, who may change what by autonomy,
// the person's lock, promote, rollback, restore); and the engine: agent nodes filing tickets and ending by the result
// their worker names, skipped paths and joins, switches, loops to their max, groups, sub-workflows, retries, timeouts,
// questions, scripts, a stuck run resumed, a run stopped, triggers, numbers, legacy flows converted, and the routes.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { event } from "../src/data/db.ts";
import * as oldRuns from "../src/flows/data/flow-runs.ts";
import * as oldVersions from "../src/flows/data/flow-versions.ts";
import * as execs from "../src/flows/data/wf-execs.ts";
import * as runs from "../src/flows/data/wf-runs.ts";
import { FLOWS_INVARIANTS } from "../src/flows/invariants.ts";
import { convertLegacy, template } from "../src/flows/legacy.ts";
import { numbersOf } from "../src/flows/numbers.ts";
import { advanceAll, resumeRun, startRun, stopRun } from "../src/flows/run.ts";
import {
  editWorkflow,
  FlowError,
  historyOf,
  liveVersion,
  promote,
  restore,
  rollback,
  saveWorkflow,
  setLocked,
} from "../src/flows/store.ts";
import { fireTriggers } from "../src/flows/triggers.ts";
import { FLOW_ROUTES } from "../src/flows/web.ts";
import { answerAsk, getAsk } from "../src/inbox/asks.ts";
import { ExprError, evaluate, renderTemplate } from "../src/lib/expr.ts";
import { loadModules } from "../src/lib/modules.ts";
import { type Doc, DocError, FORMAT, type Node } from "../src/lib/workflow-doc.ts";
import { check, errorsOf } from "../src/nodes/check.ts";
import { applyOps } from "../src/nodes/ops.ts";
import { viewDoc } from "../src/nodes/view.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { finish } from "../src/tasks/finish.ts";
import { claim, getTicket } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const ME = "human:sam";
const LEAD = "agent:lead";
loadModules(MODULES);
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
  loadModules(MODULES);
});

const fresh = (o: { autonomy?: number } = {}) => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z", ...o });
  return sim;
};
const ctx = (s: Sim) => ({ db: s.db, home: s.w.home, wc: s.wc });
const save = (
  s: Sim,
  name: string,
  doc: unknown,
  o: { actor?: string; why?: string; removes?: string[]; base?: number; draft?: boolean } = {},
) =>
  saveWorkflow(s.db, s.w.home, o.actor ?? ME, name, doc, {
    why: o.why ?? "for the test",
    ...(o.removes ? { removes: o.removes } : {}),
    ...(o.base !== undefined ? { base: o.base } : {}),
    ...(o.draft ? { draft: true } : {}),
  });
const advance = (s: Sim) => advanceAll(ctx(s));
const start = (s: Sim, name: string, o: { title?: string; input?: Record<string, unknown>; actor?: string; repo?: string } = {}) =>
  startRun(ctx(s), o.actor ?? ME, name, {
    title: o.title ?? "a thing",
    ...(o.input ? { input: o.input } : {}),
    ...(o.repo ? { repo: o.repo } : {}),
  });
/** The tickets a run's agent nodes wait on now, by node. */
const waiting = (s: Sim, run: string): Record<string, string> =>
  Object.fromEntries(execs.runningOf(s.db, run).flatMap((e) => (e.job.ticket ? [[e.node, String(e.job.ticket)]] : [])));
/** A worker runs the ticket and hands back with this handoff, as `radar done --handoff` does. */
const handBack = (s: Sim, id: string, handoff: string) => {
  claim(s.db, "conductor", id, `sim-${id}`, 3_600_000);
  finish(s.wc, `agent:worker-${id}`, id, s.get(id).claim_epoch, "review", { handoff });
};
const run = (s: Sim, id: string) => runs.get(s.db, id) as runs.RunRow;
/** Raises General's autonomy ceiling, as the person does in config. */
const ceiling = (s: Sim, max: number) => {
  const path = join(s.w.home.root, "config.json");
  const was = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  writeFileSync(path, JSON.stringify({ ...was, autonomyMax: max }));
};

const agent = (title: string, extra: Partial<Node> = {}): Node => ({ type: "core/agent@1", params: { title, repo: null }, ...extra });
const doc = (nodes: Record<string, Node>, ends: Record<string, string[]>, extra: Partial<Doc> = {}): Doc => ({
  radar: FORMAT,
  title: "A test workflow",
  nodes: { start: { type: "core/start@1" }, ...nodes },
  ends,
  ...extra,
});

/** Triage, then a fix or an answer. */
const TRIAGE = doc(
  {
    triage: agent("Triage: {run.title}", {
      after: ["start.fired"],
      outcomes: ["bug", "question", "noise"],
      outputs: { severity: { type: "text" } },
    }),
    fix: agent("Fix ({triage.severity}): {run.title}", { after: ["triage.bug"] }),
    answer: agent("Answer: {run.title}", { after: ["triage.question"] }),
  },
  {
    fixed: ["fix.done"],
    answered: ["answer.done"],
    dropped: ["triage.noise", "triage.done", "triage.cancelled", "triage.no-output", "fix.cancelled", "answer.cancelled"],
  },
);

test("expressions: paths, operators, functions and the limits; templates never fill a blank", () => {
  const vals: Record<string, unknown> = { triage: { severity: "high", tags: ["a", "b"] }, "look-up-data": { rows: [1, 2, 3] }, n: 7 };
  const look = (p: string[]) =>
    p.reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), vals);
  assert.equal(evaluate("1 + 2 * 3 == 7", look), true);
  assert.equal(evaluate("triage.severity in ['high', 'critical'] and not empty(triage.tags)", look), true);
  assert.equal(evaluate("length(look-up-data.rows) - 1", look), 2, "a dash is part of a name; spaces make it minus");
  assert.equal(evaluate("triage.missing == null", look), true, "a missing path is null");
  assert.equal(evaluate("coalesce(triage.missing, 'none')", look), "none");
  assert.equal(evaluate("matches(triage.severity, '^HI')", look), true);
  assert.throws(() => evaluate("1 +", look), ExprError);
  assert.throws(() => evaluate("launch(1)", look), /launch/);
  assert.throws(() => evaluate("x".repeat(3000), look), ExprError);
  const r = renderTemplate("Fix ({triage.severity}): {run.title}", look);
  assert.equal(r.text, "Fix (high): ");
  assert.deepEqual(r.missing, ["{run.title}"]);
});

test("the checker says what's wrong, where, and often how to fix it", () => {
  fresh();
  const codes = (d: Doc) => check(d, {}).map((p) => `${p.level === "error" ? "E" : "W"}:${p.code}@${p.path}`);
  assert.deepEqual(errorsOf(check(TRIAGE, {})), []);
  assert.ok(
    codes(doc({ a: { type: "core/nothing@1", after: ["start.fired"] } }, { ok: ["a.done"] })).some((c) =>
      c.startsWith("E:not-installed@nodes.a"),
    ),
  );
  // A value read from a node that doesn't come before.
  const late = doc(
    { a: agent("A {b.result}", { after: ["start.fired"] }), b: agent("B", { after: ["start.fired"] }) },
    { ok: ["a.done", "b.done"] },
  );
  assert.ok(codes(late).some((c) => c.startsWith("E:not-before")));
  // A cycle, and again outside a loop.
  const cyc = doc({ a: agent("A", { after: ["start.fired", "b.done"] }), b: agent("B", { after: ["a.done"] }) }, { ok: ["b.cancelled"] });
  assert.ok(codes(cyc).some((c) => c.startsWith("E:cycle")));
  assert.ok(codes(doc({ a: agent("A", { after: ["start.fired"] }) }, { again: ["a.done"] })).some((c) => c.startsWith("E:again")));
  // An outcome nothing follows is a warning; a reserved id and a trigger with an after are errors.
  const loose = codes(doc({ a: agent("A", { after: ["start.fired"] }) }, { ok: ["a.done"] }));
  assert.ok(loose.includes("W:unhandled@nodes.a"), loose.join(" "));
  assert.ok(codes(doc({ run: agent("A", { after: ["start.fired"] }) }, { ok: ["run.done"] })).some((c) => c.startsWith("E:id")));
  assert.ok(codes(doc({ again: { type: "core/start@1", after: ["start.fired"] } }, {})).some((c) => c.startsWith("E:trigger-after")));
  // Params against the type's schema, and a type's own checks.
  assert.ok(
    codes(doc({ s: { type: "core/switch@1", params: {}, after: ["start.fired"] } }, { ok: ["s.otherwise"] })).some(
      (c) => c.startsWith("E:") && c.includes("nodes.s.params"),
    ),
  );
  const badOn = doc({ a: agent("A", { after: ["start.fired"], params: { title: "A", on: ["finished"] } }) }, { ok: ["a.done"] });
  assert.ok(codes(badOn).some((c) => c === "E:state@nodes.a.params.on.0"));
});

test("operations change what they name; a batch that can't apply changes nothing", () => {
  fresh();
  const { doc: d, did } = applyOps(TRIAGE, [{ op: "set", path: "triage.params.role", value: "triager" }]);
  assert.equal((d.nodes.triage as Node).params?.role, "triager");
  assert.deepEqual(did, ['triage.params.role: unset → "triager"']);
  assert.equal((TRIAGE.nodes.triage as Node).params?.role, undefined, "the original is untouched");
  const wrapped = applyOps(TRIAGE, [
    { op: "add", id: "ship", node: agent("Ship"), in: undefined },
    { op: "connect", from: "fix.done", to: "ship" },
    { op: "unend", from: "fix.done", end: "fixed" },
    { op: "end", from: "ship.done", end: "fixed" },
    { op: "wrap", id: "fix-loop", type: "core/loop@1", params: { max: 3 }, nodes: ["fix", "ship"] },
  ]).doc;
  const loop = wrapped.nodes["fix-loop"] as Node;
  assert.deepEqual(loop.after, ["triage.bug"]);
  assert.deepEqual(Object.keys(loop.nodes ?? {}), ["fix", "ship"]);
  assert.deepEqual(wrapped.ends.fixed, ["fix-loop.done"], "an inner outcome the run ended by becomes the scope's exit");
  assert.ok(Object.values(loop.exits ?? {}).some((ps) => ps.includes("ship.done")));
  const gone = applyOps(TRIAGE, [{ op: "remove", id: "answer" }]).doc;
  assert.equal(gone.nodes.answer, undefined);
  assert.equal(gone.ends.answered, undefined, "the end only it reached goes with it");
  assert.throws(() => applyOps(TRIAGE, [{ op: "set", path: "x.y", value: 1 }]), /operation 1 \(set\)/);
  assert.match(viewDoc(TRIAGE), /triage\s+core\/agent@1[\s\S]*bug→fix/);
});

/** fix, inside fix-loop. */
const innerFix = (d: Doc): Node => ((d.nodes["fix-loop"] as Node).nodes as Record<string, Node>).fix as Node;

test("a set names a node inside a loop by its id, or by the path through the loop; a field a node hasn't got is refused, and a save says what it stored", () => {
  const s = fresh();
  const looped = applyOps(TRIAGE, [{ op: "wrap", id: "fix-loop", type: "core/loop@1", params: { max: 3 }, nodes: ["fix"] }]).doc;
  save(s, "looped", looped);
  // By its id alone, or through the loop: both reach fix's own params.
  for (const path of ["fix.params.role", "fix-loop.fix.params.role", "fix-loop.nodes.fix.params.role"]) {
    const { doc: d, did } = applyOps(looped, [{ op: "set", path, value: "triager" }]);
    assert.equal(innerFix(d).params?.role, "triager", path);
    assert.deepEqual(did, ['fix.params.role: unset → "triager"'], path);
    assert.equal((d.nodes["fix-loop"] as Node).fix, undefined, "nothing written on the loop");
  }
  // A field no node has is refused, naming what a node has.
  assert.throws(() => applyOps(looped, [{ op: "set", path: "fix-loop.retries", value: 2 }]), /retries isn't a field of a node/);
  // A node that isn't inside the one named is named by its id.
  assert.throws(() => applyOps(looped, [{ op: "set", path: "fix-loop.answer.params.role", value: "x" }]), /answer isn't in fix-loop/);
  // A document with a stray field on a node doesn't save, saying where the setting belongs.
  const stray = structuredClone(looped);
  (stray.nodes["fix-loop"] as Record<string, unknown>).fix = { params: { role: "triager" } };
  assert.throws(() => save(s, "looped", stray), /fix isn't a field of a node: it's a node of its own/);
  // An edit that changes nothing saves nothing.
  assert.throws(
    () => editWorkflow(s.db, s.w.home, ME, "looped", [{ op: "set", path: "fix-loop.params.max", value: 3 }], { why: "x" }),
    /change nothing in looped v1, so nothing was saved:\n {2}fix-loop.params.max is 3 already/,
  );
  // A save reports each value it changed as stored, and which version is live.
  const r = editWorkflow(s.db, s.w.home, ME, "looped", [{ op: "set", path: "fix-loop.fix.params.role", value: "triager" }], { why: "x" });
  assert.deepEqual(r.changes, ['~ fix.params.role: unset → "triager"']);
  assert.equal(r.liveNow, 2);
  assert.equal(innerFix(liveVersion(s.db, "looped")?.doc as Doc).params?.role, "triager");
});

test("every save is checked whole; dropping a node takes its name; a stale base is refused; versions are kept", () => {
  const s = fresh();
  assert.throws(
    () => save(s, "triage", { ...TRIAGE, nodes: { ...TRIAGE.nodes, fix: agent("Fix", { after: ["nowhere.done"] }) } }),
    (e: unknown) => {
      assert.ok(e instanceof DocError);
      assert.ok(e.problems.some((p) => p.path.startsWith("nodes.fix")));
      return true;
    },
  );
  assert.equal(liveVersion(s.db, "triage"), null, "nothing was saved");
  const v1 = save(s, "triage", TRIAGE, { why: "reports go through triage first" });
  assert.equal(v1.version, 1);
  assert.ok(v1.live);
  const dropped = applyOps(TRIAGE, [{ op: "remove", id: "answer" }]).doc;
  assert.throws(
    () => save(s, "triage", dropped),
    /drops answer, which the live version \(1\) has. If you mean to, say so: --removes answer/,
  );
  assert.equal(save(s, "triage", dropped, { removes: ["answer"] }).version, 2);
  assert.throws(() => save(s, "triage", TRIAGE, { base: 1 }), /changed since version 1: it's at 2/);
  // Edits by operations; a draft isn't live until it's promoted; rollback and restore.
  const e = editWorkflow(s.db, s.w.home, ME, "triage", [{ op: "set", path: "triage.params.role", value: "researcher" }], {
    why: "a cheaper reader",
    draft: true,
  });
  assert.equal(e.version, 3);
  assert.equal(liveVersion(s.db, "triage")?.version, 2);
  promote(s.db, s.w.home, ME, "triage", 3, "it reads fine");
  assert.equal(liveVersion(s.db, "triage")?.version, 3);
  rollback(s.db, s.w.home, ME, "triage", "it wasn't cheaper");
  assert.equal(liveVersion(s.db, "triage")?.version, 2);
  assert.equal(restore(s.db, s.w.home, ME, "triage", 1, { why: "answers are back" }).version, 4);
  assert.ok(liveVersion(s.db, "triage")?.doc.nodes.answer);
});

test("who changes what: workers never; the lead params at 3 and structure at 4; a locked workflow is the person's", () => {
  const s = fresh();
  save(s, "triage", TRIAGE);
  assert.throws(() => save(s, "triage", TRIAGE, { actor: "agent:worker-rd-1" }), /the lead's and the person's/);
  const role = [{ op: "set" as const, path: "triage.params.role", value: "triager" }];
  const structure = [{ op: "add" as const, id: "notify", node: agent("Tell support", { after: ["fix.done"] }) }];
  assert.equal(
    editWorkflow(s.db, s.w.home, LEAD, "triage", role, { why: "a narrower role" }).version,
    2,
    "at General's default ceiling (3) the lead changes params",
  );
  assert.throws(
    () => editWorkflow(s.db, s.w.home, LEAD, "triage", structure, { why: "x" }),
    /takes General's ceiling at 4 \(drive\), which only the person sets, and it's 3: save it as a draft/,
  );
  // The lead's own session runs commands as `human:<you> via lead`: still the lead's change, held and recorded as such.
  assert.throws(() => editWorkflow(s.db, s.w.home, "human:sam via lead", "triage", structure, { why: "x" }), /General's ceiling at 4/);
  const draft = editWorkflow(s.db, s.w.home, "human:sam via lead", "triage", structure, { why: "support hears of every fix", draft: true });
  assert.equal(draft.live, false, "a draft runs nothing, so the lead may save one");
  assert.equal(historyOf(s.db, "triage").find((v) => v.version === draft.version)?.by, "agent:lead");
  assert.throws(() => promote(s.db, s.w.home, LEAD, "triage", draft.version, "x"), /General's ceiling at 4/, "making it live is held");
  promote(s.db, s.w.home, ME, "triage", draft.version, "yes");
  ceiling(s, 4);
  assert.equal(
    editWorkflow(s.db, s.w.home, LEAD, "triage", [{ op: "set", path: "notify.params.title", value: "Tell support: {run.title}" }], {
      why: "x",
    }).version,
    4,
  );
  ceiling(s, 2);
  assert.throws(
    () => editWorkflow(s.db, s.w.home, LEAD, "triage", [{ op: "set", path: "triage.params.role", value: "sorter" }], { why: "x" }),
    /General's ceiling at 3/,
  );
  ceiling(s, 4);
  assert.throws(() => setLocked(s.db, LEAD, "triage", true), /locking a workflow is the person's/);
  setLocked(s.db, ME, "triage", true);
  assert.throws(
    () => editWorkflow(s.db, s.w.home, LEAD, "triage", [{ op: "set", path: "triage.params.role", value: "sorter" }], { why: "x" }),
    /locked: only the person/,
  );
  assert.ok(start(s, "triage", { actor: LEAD }).id, "starting a locked one is still the lead's");
  const bash = (command: string) =>
    decide({ tool: "bash", name: "Bash", input: { command }, cwd: "/tmp" }, loadRole(s.w.home, "lead"), s.w.home, { stage: null }).allow;
  assert.equal(bash("radar flow unlock triage"), false);
  assert.equal(bash("radar flow show triage"), true);
});

test("a run: an agent node files a ticket and ends by the result its worker names; the path not taken is skipped", () => {
  const s = fresh();
  save(s, "triage", TRIAGE);
  const r = start(s, "triage", { title: "login page 500s" });
  const t = waiting(s, r.id).triage as string;
  const ticket = getTicket(s.db, t);
  assert.equal(ticket?.title, "Triage: login page 500s");
  assert.equal(ticket?.status, "todo");
  assert.ok(ticket?.labels.includes("flow:triage"));
  assert.match(ticket?.brief ?? "", /Result: <bug \| question \| noise>[\s\S]*"severity": …/);
  assert.equal(advance(s), 0, "nothing moves while it runs");
  handBack(s, t, 'A null session.\n\n```json\n{"severity": "high"}\n```\n\nResult: bug');
  advance(s);
  assert.equal(s.get(t).status, "done", "research the run took on doesn't wait for a review");
  const fix = waiting(s, r.id).fix as string;
  assert.equal(getTicket(s.db, fix)?.title, "Fix (high): login page 500s");
  assert.match(getTicket(s.db, fix)?.brief ?? "", /What came before handed on:\s+A null session/);
  const rows = execs.ofRun(s.db, r.id);
  assert.equal(rows.find((e) => e.node === "answer")?.status, "skipped");
  assert.deepEqual(rows.find((e) => e.node === "triage")?.inputs, {}, "a row keeps where values came from, never the values");
  handBack(s, fix, "Fixed the null check.");
  advance(s);
  assert.equal(run(s, r.id).status, "ended");
  assert.equal(run(s, r.id).ended_by, "fixed");
  // Declared outputs missing: no-output, which this workflow routes to an end.
  const r2 = start(s, "triage", { title: "x" });
  handBack(s, waiting(s, r2.id).triage as string, "Result: bug");
  advance(s);
  assert.equal(run(s, r2.id).ended_by, "dropped");
});

test("an outcome nothing follows stops the run as stuck, with why; resumed after a fix, it goes on", () => {
  const s = fresh();
  const d = doc(
    { a: agent("A", { after: ["start.fired"], outcomes: ["yes", "no"] }), b: agent("B", { after: ["a.yes"] }) },
    { ok: ["b.done"] },
  );
  save(s, "f", d);
  const r = start(s, "f");
  handBack(s, waiting(s, r.id).a as string, "Result: no");
  advance(s);
  assert.equal(run(s, r.id).status, "stuck");
  assert.match(run(s, r.id).why ?? "", /a ended by no, and nothing follows that/);
  assert.equal(run(s, r.id).stuck_at, "a");
  assert.ok(s.db.prepare("SELECT 1 FROM events WHERE kind = 'flow_stuck'").get(), "the lead hears it");
  // The fix: route no to b too. Resumed on the live version, a's outcome is followed now, so a doesn't run again.
  editWorkflow(s.db, s.w.home, ME, "f", [{ op: "connect", from: "a.no", to: "b" }], { why: "no goes on too" });
  resumeRun(ctx(s), ME, r.id, { why: "no is routed now", latest: true });
  assert.equal(run(s, r.id).status, "running");
  assert.equal(execs.ofRun(s.db, r.id).filter((e) => e.node === "a").length, 1);
  handBack(s, waiting(s, r.id).b as string, "Done.");
  advance(s);
  assert.equal(run(s, r.id).ended_by, "ok");
});

test("joins, switches and groups: all waits for every branch and runs if any was taken; the first exit ends a group", () => {
  const s = fresh();
  const d = doc(
    {
      both: {
        type: "core/group@1",
        after: ["start.fired"],
        nodes: {
          docs: agent("Docs"),
          tests: agent("Tests"),
          check: {
            type: "core/switch@1",
            params: { cases: [{ outcome: "ok", when: "docs.outcome == 'done' and tests.outcome == 'done'" }], otherwise: "partly" },
            after: ["docs.done", "docs.cancelled", "tests.done", "tests.cancelled"],
            join: "all",
          },
        },
        exits: { ok: ["check.ok"], partly: ["check.partly"] },
      },
    },
    { ok: ["both.ok"], partly: ["both.partly"] },
  );
  assert.deepEqual(errorsOf(check(d, {})), []);
  save(s, "both", d);
  const r = start(s, "both");
  const w = waiting(s, r.id);
  assert.deepEqual(Object.keys(w).sort(), ["docs", "tests"], "a group's nodes with nothing before them start together");
  handBack(s, w.docs as string, "Docs written.");
  advance(s);
  assert.equal(run(s, r.id).status, "running", "all waits for the other branch");
  handBack(s, w.tests as string, "Tests written.");
  advance(s);
  assert.equal(run(s, r.id).ended_by, "ok");
});

test("a loop runs its graph again on again, at most max rounds, then ends by limit; loop.iteration counts them", () => {
  const s = fresh();
  const d = doc(
    {
      rounds: {
        type: "core/loop@1",
        params: { max: 2 },
        after: ["start.fired"],
        nodes: { fix: agent("Fix, round {loop.iteration}", { outcomes: ["fixed", "again"] }) },
        exits: { fixed: ["fix.fixed"], again: ["fix.again", "fix.done"] },
      },
    },
    { fixed: ["rounds.fixed"], gave: ["rounds.limit"] },
  );
  save(s, "loop", d);
  const r = start(s, "loop");
  const one = waiting(s, r.id).fix as string;
  assert.equal(s.get(one).title, "Fix, round 1");
  handBack(s, one, "Not yet.\n\nResult: again");
  advance(s);
  const two = waiting(s, r.id).fix as string;
  assert.notEqual(two, one);
  assert.equal(s.get(two).title, "Fix, round 2");
  handBack(s, two, "Still not.\n\nResult: again");
  advance(s);
  assert.equal(run(s, r.id).ended_by, "gave");
  assert.deepEqual(execs.ofRun(s.db, r.id).find((e) => e.node === "rounds")?.outputs, { rounds: 2 });
});

test("retry runs a node again with new work; a timeout ends it by timed-out; a run's steps are bounded", () => {
  const s = fresh();
  save(
    s,
    "retry",
    doc(
      { a: agent("A", { after: ["start.fired"], policy: { retry: { max: 1, on: ["cancelled"] }, timeout: "2h" } }) },
      { ok: ["a.done"], gave: ["a.cancelled", "a.timed-out"] },
    ),
  );
  const r = start(s, "retry");
  const first = waiting(s, r.id).a as string;
  claim(s.db, "conductor", first, `sim-${first}`, 3_600_000);
  finish(s.wc, `agent:worker-${first}`, first, s.get(first).claim_epoch, "cancelled", { handoff: "Couldn't." });
  advance(s);
  const second = waiting(s, r.id).a as string;
  assert.notEqual(second, first, "a new ticket");
  assert.equal(
    execs
      .ofRun(s.db, r.id)
      .filter((e) => e.node === "a")
      .at(-1)?.attempt,
    2,
  );
  s.advance("3h");
  advance(s);
  assert.equal(run(s, r.id).ended_by, "gave");
  assert.equal(s.get(second).status, "cancelled", "the work it timed out on is cancelled");
  // A run with more nodes than its limit stops as stuck.
  save(
    s,
    "tiny",
    doc({ a: agent("A", { after: ["start.fired"] }), b: agent("B", { after: ["a.done"] }) }, { ok: ["b.done"] }, { limits: { steps: 1 } }),
  );
  const t = start(s, "tiny");
  handBack(s, waiting(s, t.id).a as string, "Done.");
  advance(s);
  assert.equal(run(s, t.id).status, "stuck");
  assert.match(run(s, t.id).why ?? "", /its most \(limits.steps 1\)/);
});

test("a question ends by the option chosen and hands the answer on; a sub-workflow ends by the end its run reached", () => {
  const s = fresh();
  save(
    s,
    "docs",
    doc({ write: agent("Docs: {run.title}", { after: ["start.fired"] }) }, { documented: ["write.done"], skipped: ["write.cancelled"] }),
  );
  save(
    s,
    "ship",
    doc(
      {
        docs: { type: "core/workflow@1", params: { workflow: "docs" }, after: ["start.fired"] },
        ask: {
          type: "core/ask@1",
          params: {
            question: "Ship {run.title}?",
            options: [
              { outcome: "ship", choice: "Ship it" },
              { outcome: "hold", choice: "Hold it" },
            ],
            recommend: "ship",
          },
          after: ["docs.documented"],
        },
        tell: agent("Announce {run.title}", { after: ["ask.ship"] }),
      },
      {
        shipped: ["tell.done"],
        held: [
          "ask.hold",
          "ask.answered",
          "ask.withdrawn",
          "ask.timed-out",
          "docs.skipped",
          "docs.stuck",
          "docs.stopped",
          "tell.cancelled",
        ],
      },
    ),
  );
  assert.throws(
    () =>
      save(
        s,
        "docs",
        doc({ x: { type: "core/workflow@1", params: { workflow: "ship" }, after: ["start.fired"] } }, { ok: ["x.shipped"] }),
        { removes: ["write"] },
      ),
    /run itself|cycle|ship/,
  );
  const r = start(s, "ship", { title: "saved carts" });
  const child = runs.childOf(s.db, execs.ofRun(s.db, r.id).find((e) => e.node === "docs")?.id as number) as runs.RunRow;
  assert.equal(child.workflow, "docs");
  handBack(s, waiting(s, child.id).write as string, "Wrote the page.");
  advance(s);
  assert.equal(run(s, child.id).ended_by, "documented");
  const ask = getAsk(s.db, String(execs.runningOf(s.db, r.id).find((e) => e.node === "ask")?.job.ask)) as NonNullable<
    ReturnType<typeof getAsk>
  >;
  assert.equal(ask.question, "Ship saved carts?");
  answerAsk(s.db, ME, ask.id, { choice: 0 });
  advance(s);
  const tell = waiting(s, r.id).tell as string;
  assert.match(s.get(tell).brief, /answered "Ship saved carts\?": Ship it/);
  // Stopping a run stops the runs under it and leaves its tickets as they are.
  const r2 = start(s, "ship", { title: "wishlists" });
  const child2 = runs.recent(s.db, { workflow: "docs" })[0] as runs.RunRow;
  stopRun(ctx(s), ME, r2.id, "not this quarter");
  assert.equal(run(s, r2.id).status, "stopped");
  assert.equal(run(s, child2.id).status, "stopped");
  assert.equal(
    s.get(waiting(s, child2.id).write ?? (execs.ofRun(s.db, child2.id).find((e) => e.node === "write")?.job.ticket as string)).status,
    "todo",
  );
});

test("a script node ends by the outcome its exit code names; a refused command is failed, never run", async () => {
  const s = fresh();
  mkdirSync(s.w.home.roles, { recursive: true });
  writeFileSync(
    join(s.w.home.roles, "triage-script.md"),
    "---\ndescription: a script, for the tests\nscript: true\ntools: [bash, read]\n---\necho\n",
  );
  save(
    s,
    "scripted",
    doc(
      {
        check: {
          type: "core/script@1",
          params: { role: "triage-script", commands: ["echo looked", "exit 2"], exits: { "0": "blocked", "2": "handed-on" } },
          after: ["start.fired"],
        },
        model: agent("Take over", { after: ["check.handed-on"] }),
      },
      { blocked: ["check.blocked"], done: ["model.done"], failed: ["check.failed", "model.cancelled"] },
    ),
  );
  const r = start(s, "scripted");
  for (let i = 0; i < 50 && !waiting(s, r.id).model && run(s, r.id).status === "running"; i++) {
    await new Promise((ok) => setTimeout(ok, 50));
    advance(s);
  }
  assert.ok(waiting(s, r.id).model, "exit 2 named handed-on, which leads to the model");
  assert.match(execs.ofRun(s.db, r.id).find((e) => e.node === "check")?.handoff ?? "", /looked/);
  save(
    s,
    "refused",
    doc(
      {
        check: {
          type: "core/script@1",
          params: { role: "triage-script", commands: ["git push origin HEAD --force"] },
          after: ["start.fired"],
        },
      },
      { ok: ["check.done"], failed: ["check.failed"] },
    ),
  );
  const r2 = start(s, "refused");
  assert.equal(run(s, r2.id).ended_by, "failed");
  assert.match(execs.ofRun(s.db, r2.id).find((e) => e.node === "check")?.error ?? "", /was refused/);
});

test("triggers: an event that matches starts one run, never from a workflow's own tickets; at most max a day", () => {
  const s = fresh();
  save(
    s,
    "reports",
    doc(
      {
        "on-report": {
          type: "core/event@1",
          params: {
            event: "flow_test",
            where: "event.kind == 'flow_test' and event.label == 'report'",
            title: "Report: {event.title}",
            max: 2,
          },
        },
        read: agent("Read {on-report.event.title}", { after: ["start.fired", "on-report.fired"] }),
      },
      { read: ["read.done", "read.cancelled"] },
    ),
  );
  assert.deepEqual(fireTriggers(ctx(s)), [], "the first pass only notes where the log is");
  event(s.db, ME, "flow_test", null, { label: "report", title: "checkout breaks" });
  event(s.db, ME, "flow_test", null, { label: "other", title: "ignored" });
  const started = fireTriggers(ctx(s));
  assert.equal(started.length, 1);
  const r = run(s, started[0] as string);
  assert.equal(r.title, "Report: checkout breaks");
  assert.equal(r.trigger, "on-report");
  assert.equal(s.get(waiting(s, r.id).read as string).title, "Read checkout breaks");
  assert.deepEqual(fireTriggers(ctx(s)), [], "an event starts one run");
  for (const t of ["a", "b"]) event(s.db, ME, "flow_test", null, { label: "report", title: t });
  assert.equal(fireTriggers(ctx(s)).length, 1, "the second run today is its most");
  assert.ok(s.db.prepare("SELECT 1 FROM events WHERE kind = 'flow_trigger_limited'").get());
});

test("numbers: how runs end, the goal's metric, and each node's outcomes", () => {
  const s = fresh();
  save(s, "triage", {
    ...TRIAGE,
    goal: {
      about: "most reports fixed or answered",
      metric: { name: "fixed or answered", ends: ["fixed", "answered"], want: "high", target: 0.5 },
    },
  });
  for (const [result, ending] of [
    ["bug", "Fixed."],
    ["noise", ""],
    ["question", "Answered."],
  ] as const) {
    const r = start(s, "triage");
    handBack(s, waiting(s, r.id).triage as string, `\`\`\`json\n{"severity": "low"}\n\`\`\`\n\nResult: ${result}`);
    advance(s);
    const next = Object.values(waiting(s, r.id))[0];
    if (next) {
      handBack(s, next, ending);
      advance(s);
    }
  }
  const n = numbersOf(s.db, "triage", liveVersion(s.db, "triage")?.doc ?? null);
  assert.equal(n.runs, 3);
  assert.deepEqual(n.ends, { fixed: 1, dropped: 1, answered: 1 });
  assert.equal(Math.round((n.metric?.value ?? 0) * 100), 67);
  assert.equal(n.metric?.ok, true);
  assert.deepEqual(n.nodes.find((x) => x.node === "triage")?.outcomes, { bug: 1, noise: 1, question: 1 });
});

test("flows saved in the step format become workflows, checked; one that loops back is named for the lead", () => {
  const s = fresh();
  assert.equal(template("Fix ({steps.triage.severity}): {title}"), "Fix ({triage.severity}): {run.title}");
  oldVersions.insert(s.db, {
    name: "old-triage",
    version: 1,
    by: ME,
    at: s.now(),
    why: "reports go through triage",
    body: {
      title: "A report, triaged",
      about: "",
      start: "triage",
      steps: {
        triage: {
          ticket: { title: "Triage: {title}", repo: null },
          results: ["bug", "noise"],
          output: { severity: "string" },
          on: { bug: "fix", noise: "end:dropped", otherwise: "end:unclear" },
        },
        fix: {
          ticket: { title: "Fix ({steps.triage.severity}): {title}", repo: null },
          retry: { on: ["cancelled"], max: 1 },
          on: { done: "end:fixed", cancelled: "end:dropped" },
        },
      },
      triggers: [{ event: "created", where: { labels: "report" }, title: "{event.title}", max: 20 }],
    },
  });
  oldVersions.insert(s.db, {
    name: "old-loop",
    version: 1,
    by: ME,
    at: s.now(),
    why: "x",
    body: {
      title: "Round and round",
      about: "",
      start: "a",
      steps: {
        a: { ticket: { title: "A" }, on: { done: "b", cancelled: "end:x" } },
        b: { ticket: { title: "B" }, on: { done: "a", cancelled: "end:x" } },
      },
    },
  });
  oldRuns.insert(s.db, {
    id: "fr-aaaaaa",
    flow: "old-triage",
    version: 1,
    body: {} as never,
    title: "a run",
    by: ME,
    status: "running",
    started_at: s.now(),
  });
  assert.deepEqual(convertLegacy(s.db, s.w.home), ["old-triage"]);
  const d = liveVersion(s.db, "old-triage")?.doc as Doc;
  assert.equal((d.nodes.triage as Node).type, "core/agent@1");
  assert.deepEqual((d.nodes.fix as Node).after, ["triage.bug"]);
  assert.equal((d.nodes["trigger-1"] as Node).params?.where, '"report" in event.labels');
  assert.ok(d.ends.unclear?.includes("triage.done"), "otherwise covers the outcomes no other exit names");
  assert.equal(liveVersion(s.db, "old-loop"), null);
  assert.ok(s.db.prepare("SELECT 1 FROM events WHERE kind = 'flow_convert_failed' AND json_extract(payload, '$.name') = 'old-loop'").get());
  assert.equal(oldRuns.get(s.db, "fr-aaaaaa")?.status, "stopped");
  assert.deepEqual(convertLegacy(s.db, s.w.home), [], "each is tried once");
  const r = start(s, "old-triage", { title: "it works" });
  assert.equal(s.get(waiting(s, r.id).triage as string).title, "Triage: it works");
});

test("invariant flow-moves: a run never waits on a ticket whose work is over", () => {
  const s = fresh();
  save(s, "f", doc({ a: agent("A", { after: ["start.fired"] }) }, { ok: ["a.done", "a.cancelled"] }));
  const r = start(s, "f");
  const t = waiting(s, r.id).a as string;
  s.db.prepare("UPDATE tickets SET status = 'done', updated_at = ? WHERE id = ?").run(s.now(), t);
  const since = s.now() - 1000;
  s.advance("20m");
  const inv = FLOWS_INVARIANTS[0] as (typeof FLOWS_INVARIANTS)[number];
  assert.equal(inv.check(s.db, since, {} as never).length, 1);
  advance(s);
  assert.equal(inv.check(s.db, since, {} as never).length, 0);
});

test("the Flow page checks, saves (with every problem when refused), starts, locks and stops through its routes", async () => {
  const s = fresh();
  const call = async (method: string, path: string, body: Record<string, unknown> = {}, actor = "human:sam via ui") => {
    for (const r of FLOW_ROUTES) {
      if (r.method !== method) continue;
      const m = typeof r.path === "string" ? (r.path === path ? [] : null) : new RegExp(`^(?:${r.path.source})$`).exec(path)?.slice(1);
      if (!m) continue;
      return r.handle({ c: { db: s.db, home: s.w.home } as never, actor, params: m, query: {}, body: async () => body } as never);
    }
    throw new Error(`no route ${method} ${path}`);
  };
  const types = (await call("GET", "/api/flows/types")) as { types: { type: string }[] };
  assert.ok(types.types.some((t) => t.type === "core/agent@1"));
  const bad = (await call("PATCH", "/api/flows/f", {
    doc: { ...TRIAGE, nodes: { ...TRIAGE.nodes, fix: agent("x", { after: ["nope.done"] }) } },
    why: "x",
  })) as { ok: boolean; problems: { path: string }[] };
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some((p) => p.path.startsWith("nodes.fix")));
  const saved = (await call("PATCH", "/api/flows/f", { doc: TRIAGE, why: "from the page" })) as { ok: boolean; version: number };
  assert.deepEqual([saved.ok, saved.version], [true, 1]);
  const started = (await call("POST", "/api/flows/f/start", { title: "x" })) as { id: string };
  assert.equal(s.get(waiting(s, started.id).triage as string).title, "Triage: x");
  await assert.rejects(call("POST", "/api/flows/f/lock", { locked: true }, LEAD), /the person's/);
  await call("POST", "/api/flows/f/lock", { locked: true });
  const view = (await call("GET", "/api/flows")) as { flows: { locked: boolean; text: string }[] };
  assert.equal(view.flows[0]?.locked, true);
  assert.match(view.flows[0]?.text ?? "", /triage/);
  await call("POST", `/api/flow-runs/${started.id}/stop`, { why: "not needed" });
  assert.equal(run(s, started.id).status, "stopped");
  assert.throws(() => {
    throw new FlowError("x");
  }, FlowError);
});
