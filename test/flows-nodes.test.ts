// The node types and joins added once workflows needed them (docs/plans/workflow-language.md, "Later, when a real
// workflow needs it"): values and text computed from the run, lists typed by their items, a node that starts on the
// nth of its tokens, a race that names its winner, and a map that runs its graph once per item, a few at a time.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import * as execs from "../src/flows/data/wf-execs.ts";
import * as runs from "../src/flows/data/wf-runs.ts";
import { advanceAll, startRun } from "../src/flows/run.ts";
import { saveWorkflow } from "../src/flows/store.ts";
import { evaluate } from "../src/lib/expr.ts";
import { loadModules } from "../src/lib/modules.ts";
import { type Doc, FORMAT, type Node } from "../src/lib/workflow-doc.ts";
import { check, errorsOf } from "../src/nodes/check.ts";
import { assignable, fits } from "../src/nodes/types.ts";
import { finish } from "../src/tasks/finish.ts";
import { claim, setStatus } from "../src/tasks/tickets.ts";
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
const ctx = (s: Sim) => ({ db: s.db, home: s.w.home, wc: s.wc });
const doc = (nodes: Record<string, Node>, ends: Record<string, string[]>, extra: Partial<Doc> = {}): Doc => ({
  radar: FORMAT,
  title: "A test workflow",
  nodes: { start: { type: "core/start@1" }, ...nodes },
  ends,
  ...extra,
});
const save = (s: Sim, name: string, d: Doc) => saveWorkflow(s.db, s.w.home, ME, name, d, { why: "for the test" });
const run = (s: Sim, id: string) => runs.get(s.db, id) as runs.RunRow;
const agent = (title: string, extra: Partial<Node> = {}): Node => ({ type: "core/agent@1", params: { title, repo: null }, ...extra });
const tickets = (s: Sim, id: string, node: string) =>
  execs
    .runningOf(s.db, id)
    .filter((e) => e.node === node)
    .map((e) => String(e.job.ticket));
const handBack = (s: Sim, id: string, handoff = "Done.") => {
  claim(s.db, "conductor", id, `sim-${id}`, 3_600_000);
  finish(s.wc, `agent:worker-${id}`, id, s.get(id).claim_epoch, "review", { handoff });
};
const problems = (s: Sim, d: Doc) => check(d, { db: s.db, home: s.w.home, name: "t" });

test("the expression language's conditional and list functions", () => {
  const v = (e: string, o: Record<string, unknown> = {}) => evaluate(e, (p) => o[p[0] as string]);
  assert.equal(v("if(n > 2, 'many', 'few')", { n: 3 }), "many");
  assert.equal(v("join(xs, ' / ')", { xs: ["a", "b"] }), "a / b");
  assert.deepEqual(v("split('a,b', ',')"), ["a", "b"]);
  assert.deepEqual([v("sum([1, 2, 3])"), v("max([4, 9, 2])"), v("min(4, 9, 2)"), v("round(2.345, 2)")], [6, 9, 2, 2.35]);
  assert.deepEqual([v("first(xs)", { xs: [] }), v("last(['a', 'b'])"), v("sum(null)")], [null, "b", 0]);
  assert.throws(() => v("sum('x')"), /needs a list/);
});

test("lists are typed by their items, and a value is checked against its type as it runs", () => {
  assert.ok(assignable("list<number>", "list<text>"), "numbers go into text");
  assert.ok(assignable("list", "list<text>") && assignable("list<text>", "list"));
  assert.ok(!assignable("list<json>", "list<number>"));
  assert.ok(assignable("text", "list") && !assignable("text", "list<number>"));
  assert.ok(fits([1, 2], "list<number>") && !fits([1, "x"], "list<number>") && fits(["a"], "list"));
  assert.ok(fits({ a: 1 }, "json") && !fits("1", "number"));
});

test("compute and text: values of their types from the run, a value that isn't its type fails, and the checker reads their types", () => {
  const s = fresh();
  const d = doc(
    {
      sum: {
        type: "core/compute@1",
        params: {
          values: {
            n: { expr: "length(input.names)", type: "number" },
            many: { expr: "length(input.names) > 2", type: "bool" },
            names: { expr: "input.names", type: "list<text>" },
          },
        },
        after: ["start.fired"],
      },
      note: { type: "core/text@1", params: { template: "{sum.n} names for {run.title}" }, after: ["sum.done"] },
    },
    { done: ["note.done"], failed: ["sum.failed"] },
    { inputs: { names: { type: "list<text>" } } },
  );
  assert.deepEqual(errorsOf(problems(s, d)), []);
  save(s, "count", d);
  const r = startRun(ctx(s), ME, "count", { title: "the team", input: { names: ["a", "b", "c"] } });
  assert.equal(run(s, r.id).ended_by, "done", "pure nodes run at once");
  const rows = execs.ofRun(s.db, r.id);
  assert.deepEqual(rows.find((e) => e.node === "sum")?.outputs, { n: 3, many: true, names: ["a", "b", "c"] });
  assert.equal(rows.find((e) => e.node === "note")?.outputs.text, "3 names for the team");

  const wrong = structuredClone(d);
  (wrong.nodes.sum as Node).params = { values: { n: { expr: "input.names", type: "number" } } };
  save(s, "wrong", wrong);
  const w = startRun(ctx(s), ME, "wrong", { title: "x", input: { names: ["a"] } });
  assert.equal(run(s, w.id).ended_by, "failed");
  assert.match(String(execs.ofRun(s.db, w.id).find((e) => e.node === "sum")?.error), /n is \["a"\], not number/);

  const typed = doc(
    {
      sum: { type: "core/compute@1", params: { values: { n: { expr: "1", type: "numbr" } } }, after: ["start.fired"] },
      each: {
        type: "core/map@1",
        inputs: { items: { from: "sum.n" } },
        nodes: { one: { type: "core/text@1", params: { template: "{item}" } } },
        exits: { done: ["one.done"] },
        after: ["sum.done"],
      },
    },
    { done: ["each.done"], failed: ["each.failed", "sum.failed"] },
  );
  assert.ok(problems(s, typed).some((p) => p.path === "nodes.sum.params.values.n.type" && /no value type numbr/.test(p.message)));
});

test("a join of n starts on the nth token, and n is checked against its ports", () => {
  const s = fresh();
  const d = doc(
    {
      a: agent("A", { after: ["start.fired"] }),
      b: agent("B", { after: ["start.fired"] }),
      c: agent("C", { after: ["start.fired"] }),
      two: { type: "core/text@1", params: { template: "two of three" }, after: ["a.done", "b.done", "c.done"], join: { n: 2 } },
    },
    { done: ["two.done"], dropped: ["a.cancelled", "b.cancelled", "c.cancelled"] },
  );
  save(s, "quorum", d);
  const r = startRun(ctx(s), ME, "quorum", { title: "x" });
  handBack(s, tickets(s, r.id, "a")[0] as string);
  advanceAll(ctx(s));
  assert.equal(run(s, r.id).status, "running", "one token of two");
  handBack(s, tickets(s, r.id, "c")[0] as string);
  advanceAll(ctx(s));
  assert.equal(run(s, r.id).ended_by, "done", "the second token starts it");
  const bad = structuredClone(d);
  (bad.nodes.two as Node).join = { n: 4 };
  assert.ok(problems(s, bad).some((p) => p.path === "nodes.two.join.n" && p.level === "error"));
});

test("a race ends by whichever branch gets there first, cancels the other, and names its winner", () => {
  const s = fresh();
  save(
    s,
    "first",
    doc(
      {
        either: {
          type: "core/race@1",
          nodes: { cheap: agent("Cheap try"), strong: agent("Strong try") },
          exits: { answered: ["cheap.done", "strong.done"], none: ["cheap.cancelled", "strong.cancelled"] },
          after: ["start.fired"],
        },
        say: { type: "core/text@1", params: { template: "{either.winner} answered" }, after: ["either.answered"] },
      },
      { done: ["say.done"], none: ["either.none"] },
    ),
  );
  const r = startRun(ctx(s), ME, "first", { title: "x" });
  const strong = tickets(s, r.id, "strong")[0] as string;
  const cheap = tickets(s, r.id, "cheap")[0] as string;
  handBack(s, strong);
  advanceAll(ctx(s));
  assert.equal(run(s, r.id).ended_by, "done");
  assert.equal(execs.ofRun(s.db, r.id).find((e) => e.node === "say")?.outputs.text, "strong answered");
  assert.equal(execs.ofRun(s.db, r.id).find((e) => e.node === "cheap")?.status, "cancelled");
  assert.equal(s.get(cheap).status, "cancelled", "the loser's ticket is withdrawn");
  const one = doc(
    { solo: { type: "core/race@1", nodes: { only: agent("Only") }, exits: { done: ["only.done"] }, after: ["start.fired"] } },
    { done: ["solo.done"] },
  );
  assert.ok(problems(s, one).some((p) => p.code === "race"));
});

test("a map runs its graph once per item, a few at a time, reads each item, and gathers what each ended with", () => {
  const s = fresh();
  const d = doc(
    {
      each: {
        type: "core/map@1",
        params: { concurrency: 2, failures: 1 },
        inputs: { items: { from: "input.checks" } },
        nodes: {
          fix: agent("Fix {item} ({map.index})", { outputs: { note: { type: "text" } } }),
        },
        exits: { done: ["fix.done"], failed: ["fix.cancelled", "fix.no-output"] },
        after: ["start.fired"],
      },
      sum: { type: "core/compute@1", params: { values: { failed: { expr: "each.failed", type: "number" } } }, after: ["each.done"] },
    },
    { fixed: ["sum.done"], gave: ["each.failed", "sum.failed"] },
    { inputs: { checks: { type: "list<text>" } } },
  );
  assert.deepEqual(errorsOf(problems(s, d)), []);
  save(s, "each", d);
  const r = startRun(ctx(s), ME, "each", { title: "x", input: { checks: ["lint", "types", "tests"] } });
  let open = tickets(s, r.id, "fix");
  assert.equal(open.length, 2, "two at a time");
  assert.deepEqual(open.map((t) => s.get(t).title).sort(), ["Fix lint (1)", "Fix types (2)"]);
  handBack(s, open.find((t) => s.get(t).title.includes("lint")) as string, 'Fixed.\n\n```json\n{"note": "a lint rule"}\n```');
  advanceAll(ctx(s));
  open = tickets(s, r.id, "fix");
  assert.ok(
    open.some((t) => s.get(t).title === "Fix tests (3)"),
    "the third starts when one ends",
  );
  setStatus(s.db, ME, open.find((t) => s.get(t).title.includes("types")) as string, "cancelled", { reason: "not ours" });
  advanceAll(ctx(s));
  assert.equal(run(s, r.id).status, "running", "one failure is allowed");
  handBack(s, tickets(s, r.id, "fix")[0] as string, 'Fixed.\n\n```json\n{"note": "a flaky test"}\n```');
  advanceAll(ctx(s));
  assert.equal(run(s, r.id).ended_by, "fixed");
  const results = execs.ofRun(s.db, r.id).find((e) => e.node === "each")?.outputs.results as {
    index: number;
    exit: string;
    note?: string;
  }[];
  assert.deepEqual(
    results.map((x) => [x.index, x.exit, x.note ?? null]),
    [
      [1, "done", "a lint rule"],
      [2, "failed", null],
      [3, "done", "a flaky test"],
    ],
  );

  const strict = structuredClone(d);
  (strict.nodes.each as Node).params = { concurrency: 3 };
  save(s, "strict", strict);
  const t = startRun(ctx(s), ME, "strict", { title: "x", input: { checks: ["a", "b", "c"] } });
  const all = tickets(s, t.id, "fix");
  setStatus(s.db, ME, all[0] as string, "cancelled", { reason: "no" });
  advanceAll(ctx(s));
  assert.equal(run(s, t.id).ended_by, "gave", "past its failures it fails at once");
  assert.ok(
    all.slice(1).every((x) => s.get(x).status === "cancelled"),
    "and the items still running are cancelled",
  );

  const none = startRun(ctx(s), ME, "each", { title: "x", input: { checks: [] } });
  assert.equal(run(s, none.id).ended_by, "fixed", "an empty list is done at once");
  const outside = structuredClone(d);
  (outside.nodes.sum as Node).params = { values: { x: { expr: "item", type: "text" } } };
  assert.ok(problems(s, outside).some((p) => /item is only inside a core\/map/.test(p.message)));
});

test("inputs given as text are read as their declared types, and comparing a typed input with another type warns", () => {
  const s = fresh();
  const d = doc(
    {
      pick: {
        type: "core/compute@1",
        params: {
          values: {
            urgent: { expr: "input.urgent", type: "bool" },
            more: { expr: "input.count + 1", type: "number" },
            names: { expr: "input.names", type: "list<text>" },
          },
        },
        after: ["start.fired"],
      },
    },
    { done: ["pick.done"], failed: ["pick.failed"] },
    { inputs: { urgent: { type: "bool" }, count: { type: "number" }, names: { type: "list<text>" } } },
  );
  save(s, "typed", d);
  // `--input urgent=false` arrives as text: it's the bool false, not a string that's always true.
  const r = startRun(ctx(s), ME, "typed", { title: "t", input: { urgent: "false", count: "2", names: '["a","b"]' } });
  assert.deepEqual(execs.ofRun(s.db, r.id).find((e) => e.node === "pick")?.outputs, { urgent: false, more: 3, names: ["a", "b"] });
  assert.throws(
    () => startRun(ctx(s), ME, "typed", { title: "t", input: { urgent: "no", count: "2", names: "[]" } }),
    /input urgent is a bool, and "no" isn't one/,
  );
  assert.throws(
    () => startRun(ctx(s), ME, "typed", { title: "t", input: { urgent: "true", count: "two", names: "[]" } }),
    /input count is a number/,
  );

  const quoted = doc(
    {
      only: {
        type: "core/compute@1",
        params: { values: { yes: { expr: "input.urgent == 'true'", type: "bool" } } },
        after: ["start.fired"],
      },
    },
    { done: ["only.done"], failed: ["only.failed"] },
    { inputs: { urgent: { type: "bool" } } },
  );
  const warned = problems(s, quoted).filter((p) => p.code === "compare");
  assert.equal(warned.length, 1);
  assert.match(warned[0]?.message ?? "", /input.urgent is a bool, compared here with the text "true": they're never equal/);
  assert.equal(warned[0]?.level, "warning");
});

test("core/command runs one of Radar's tooled commands as the run's author: arguments checked on save, judged by the policy", async () => {
  const s = fresh();
  const was = process.env.RADAR_HOME;
  // The command runs as a child process: it must open this test's home, never the person's.
  process.env.RADAR_HOME = s.w.home.root;
  try {
    const t = s.ticket("Tidy the importer");
    const bad = doc(
      {
        a: { type: "core/command@1", params: { command: "no such" }, after: ["start.fired"] },
        b: { type: "core/command@1", params: { command: "note", args: { id: 3 } }, after: ["start.fired"] },
      },
      { done: ["a.done", "b.done"], failed: ["a.failed", "b.failed"] },
    );
    assert.deepEqual(
      errorsOf(problems(s, bad)).map((p) => [p.path, p.code]),
      [
        ["nodes.a.params.command", "command"],
        ["nodes.b.params.args", "param"],
      ],
    );
    const d = doc(
      {
        say: { type: "core/text@1", params: { template: "Looked at {run.title}" }, after: ["start.fired"] },
        note: {
          type: "core/command@1",
          params: { command: "note", args: { id: t.id } },
          inputs: { text: { from: "say.text" } },
          after: ["say.done"],
        },
      },
      { done: ["note.done"], failed: ["note.failed"] },
    );
    assert.deepEqual(errorsOf(problems(s, d)), []);
    save(s, "noting", d);
    const r = startRun(ctx(s), ME, "noting", { title: "the importer" });
    for (let i = 0; i < 100 && run(s, r.id).status === "running"; i++) {
      await new Promise((ok) => setTimeout(ok, 100));
      advanceAll(ctx(s));
    }
    const rows = execs.ofRun(s.db, r.id);
    assert.equal(run(s, r.id).ended_by, "done", rows.find((e) => e.node === "note")?.error ?? "");
    assert.equal(rows.find((e) => e.node === "note")?.outputs.text, `noted on ${t.id}`);
    const notes = s.db.prepare("SELECT actor, payload FROM events WHERE kind = 'note' AND ticket = ?").all(t.id) as {
      actor: string;
      payload: string;
    }[];
    assert.deepEqual(
      notes.map((n) => [n.actor.startsWith("human:"), JSON.parse(n.payload).text]),
      [[true, "Looked at the importer"]],
      "the person's run notes as the person",
    );

    // Run by Radar, it's judged as Radar's own shell command: a lead with no shell is refused before anything runs.
    mkdirSync(s.w.home.roles, { recursive: true });
    writeFileSync(join(s.w.home.roles, "lead.md"), "---\ndescription: a lead with no shell, for the test\ntools: [write]\n---\nLead.\n");
    const r2 = startRun(ctx(s), "agent:lead", "noting", { title: "again" });
    for (let i = 0; i < 5 && run(s, r2.id).status === "running"; i++) advanceAll(ctx(s));
    assert.equal(run(s, r2.id).ended_by, "failed");
    assert.match(execs.ofRun(s.db, r2.id).find((e) => e.node === "note")?.error ?? "", /^refused: /);
  } finally {
    if (was === undefined) delete process.env.RADAR_HOME;
    else process.env.RADAR_HOME = was;
  }
});
