// Improving a workflow (docs/plans/workflow-language.md, phase 4): numbers per edge, a loop's rework among them; `why`
// naming a failed contract before anything else; a dry run that takes a version's path on a run's recorded outcomes
// (or assumed ones) with nothing filed or run; and a version the lead made that broke a guardrail put back by Radar,
// while the person's stays.

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import * as execs from "../src/flows/data/wf-execs.ts";
import * as runs from "../src/flows/data/wf-runs.ts";
import * as tries from "../src/flows/data/wf-tries.ts";
import { dryRun } from "../src/flows/dry-run.ts";
import { guardLive, MIN_RUNS } from "../src/flows/guard.ts";
import { numbersOf } from "../src/flows/numbers.ts";
import { advanceAll, startRun } from "../src/flows/run.ts";
import { liveVersion, promote, saveWorkflow } from "../src/flows/store.ts";
import { compare, compareText, guardTries, startTry, stopTry, versionFor } from "../src/flows/tries.ts";
import { FLOW_ROUTES } from "../src/flows/web.ts";
import { whyRun, whyText } from "../src/flows/why.ts";
import { loadModules } from "../src/lib/modules.ts";
import { type Doc, FORMAT, type Node } from "../src/lib/workflow-doc.ts";
import { finish } from "../src/tasks/finish.ts";
import { claim, setStatus } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const ME = "human:sam";
const LEAD = "agent:lead";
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
const save = (s: Sim, name: string, d: Doc, actor = ME) => saveWorkflow(s.db, s.w.home, actor, name, d, { why: "for the test" });
const agent = (title: string, extra: Partial<Node> = {}): Node => ({ type: "core/agent@1", params: { title, repo: null }, ...extra });
const doc = (nodes: Record<string, Node>, ends: Record<string, string[]>, extra: Partial<Doc> = {}): Doc => ({
  radar: FORMAT,
  title: "A test workflow",
  nodes: { start: { type: "core/start@1" }, ...nodes },
  ends,
  ...extra,
});
const run = (s: Sim, id: string) => runs.get(s.db, id) as runs.RunRow;
const ticketOf = (s: Sim, id: string, node: string) => String(execs.runningOf(s.db, id).find((e) => e.node === node)?.job.ticket);
const handBack = (s: Sim, id: string, handoff: string) => {
  claim(s.db, "conductor", id, `sim-${id}`, 3_600_000);
  finish(s.wc, `agent:worker-${id}`, id, s.get(id).claim_epoch, "review", { handoff });
};
const ticketCount = (s: Sim) => (s.db.prepare("SELECT COUNT(*) AS n FROM tickets").get() as { n: number }).n;

const TRIAGE = doc(
  {
    triage: agent("Triage: {run.title}", { after: ["start.fired"], outcomes: ["bug", "question"], contract: { result: "value != ''" } }),
    fix: agent("Fix: {run.title}", { after: ["triage.bug"] }),
    answer: agent("Answer: {run.title}", { after: ["triage.question"] }),
  },
  { fixed: ["fix.done"], answered: ["answer.done"], dropped: ["triage.done", "triage.cancelled", "fix.cancelled", "answer.cancelled"] },
  {
    goal: { about: "reports end answered or fixed", metric: { name: "resolved", ends: ["fixed", "answered"], want: "high", target: 0.8 } },
  },
);

/** One run of TRIAGE through to its end, by the result its triage names. */
const through = (s: Sim, result: "bug" | "question") => {
  const r = startRun(ctx(s), ME, "triage", { title: `a ${result}` });
  handBack(s, ticketOf(s, r.id, "triage"), `Read it.\n\nResult: ${result}`);
  advanceAll(ctx(s));
  handBack(s, ticketOf(s, r.id, result === "bug" ? "fix" : "answer"), "Done.");
  advanceAll(ctx(s));
  return r.id;
};

test("numbers per edge: how often each outcome led on, and a loop's rounds after its first as rework", () => {
  const s = fresh();
  save(s, "triage", TRIAGE);
  for (const r of ["bug", "question", "question"] as const) through(s, r);
  const n = numbersOf(s.db, "triage", TRIAGE);
  const edge = (from: string) => n.edges.find((e) => e.from === from);
  assert.deepEqual([edge("triage.question")?.taken, edge("triage.bug")?.taken], [2, 1]);
  assert.deepEqual(edge("triage.question")?.to, ["answer"]);
  assert.equal(edge("answer.done")?.to[0], "end:answered");

  const LOOP = doc(
    {
      "fix-loop": {
        type: "core/loop@1",
        params: { max: 3 },
        after: ["start.fired"],
        nodes: { fix: agent("Fix, round {loop.iteration}", { outcomes: ["clean", "again"] }) },
        exits: { clean: ["fix.clean"], again: ["fix.again"] },
      },
    },
    { clean: ["fix-loop.clean"], gave: ["fix-loop.limit"] },
  );
  save(s, "looped", LOOP);
  const r = startRun(ctx(s), ME, "looped", { title: "x" });
  for (const result of ["again", "again", "clean"]) {
    handBack(s, ticketOf(s, r.id, "fix"), `Result: ${result}`);
    advanceAll(ctx(s));
  }
  assert.equal(run(s, r.id).ended_by, "clean");
  const again = numbersOf(s.db, "looped", LOOP).edges.find((e) => e.from === "fix-loop.again");
  assert.equal(again?.taken, 2, "two rounds after the first");
  assert.equal(Math.round((again?.share ?? 0) * 3), 2);
});

test("why: a failed contract is named first, then the node the run stuck at, all read from its records", () => {
  const s = fresh();
  save(
    s,
    "triage",
    doc(
      {
        triage: agent("Triage", {
          after: ["start.fired"],
          outcomes: ["bug"],
          outputs: { severity: { type: "text" } },
          contract: { severity: "value in ['low', 'high']" },
        }),
        fix: agent("Fix", { after: ["triage.bug"] }),
      },
      { fixed: ["fix.done"] },
      { goal: { about: "fixed", metric: { name: "fixed", ends: ["fixed"], want: "high" } } },
    ),
  );
  const r = startRun(ctx(s), ME, "triage", { title: "checkout 500s" });
  handBack(s, ticketOf(s, r.id, "triage"), 'Bad.\n\n```json\n{"severity": "urgent"}\n```\n\nResult: bug');
  advanceAll(ctx(s));
  setStatus(s.db, ME, ticketOf(s, r.id, "fix"), "cancelled", { reason: "not worth it" });
  advanceAll(ctx(s));
  assert.equal(run(s, r.id).status, "stuck", "fix.cancelled leads nowhere");
  const w = whyRun(s.db, r.id);
  assert.ok(w);
  assert.equal(w.findings[0]?.kind, "contract");
  assert.equal(w.findings[0]?.node, "triage");
  assert.equal(w.findings[1]?.kind, "stuck");
  assert.equal(w.findings[1]?.node, "fix");
  assert.match(whyText(w), /Where to look, most certain first:\n {2}1\. triage: its contract failed: severity/);
  assert.match(whyText(w), /no model was asked/);
});

test("a dry run takes a version's path on a run's recorded outcomes, or assumed ones, and files nothing", () => {
  const s = fresh();
  save(s, "triage", TRIAGE);
  const was = through(s, "question");
  const v2 = structuredClone(TRIAGE);
  v2.nodes.check = {
    type: "core/script@1",
    params: { role: "lead", commands: ["touch should-not-exist"] },
    after: ["triage.question"],
  };
  (v2.nodes.answer as Node).after = ["check.done"];
  v2.ends.dropped = [...(v2.ends.dropped ?? []), "check.failed"];
  saveWorkflow(s.db, s.w.home, ME, "triage", v2, { why: "check before answering", draft: true });
  const before = ticketCount(s);
  const d = dryRun(ctx(s), ME, "triage", { replay: was });
  assert.equal(d.version, 2, "the newest version, draft or not");
  assert.equal(d.end, "answered");
  assert.deepEqual(
    d.steps.map((x) => `${x.node}:${x.outcome}:${x.how}`),
    ["start:fired:ran", "triage:question:replayed", "check:done:guessed", "answer:done:replayed"],
  );
  const bug = dryRun(ctx(s), ME, "triage", { replay: was, assume: { triage: "bug" } });
  assert.equal(bug.end, "fixed");
  assert.equal(bug.steps.find((x) => x.node === "triage")?.how, "assumed");
  assert.equal(ticketCount(s), before, "nothing was filed");
  assert.equal(liveVersion(s.db, "triage")?.version, 1, "a dry run changes nothing");
  assert.ok(!existsSync(join(s.w.home.logs, "flows")), "the script node didn't run");
});

test("a version the lead made that broke a guardrail its parent kept is put back; the person's stays and the lead hears", () => {
  const s = fresh();
  const path = join(s.w.home.root, "config.json");
  writeFileSync(path, JSON.stringify({ ...(existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}), autonomyMax: 4 }));
  const guarded = (title: string) =>
    ({
      ...TRIAGE,
      title,
      goal: { about: "few bugs", guardrails: [{ name: "bugs", ends: ["fixed"], want: "low", limit: 0.5 }] },
    }) as Doc;
  save(s, "triage", guarded("v1"));
  for (let i = 0; i < MIN_RUNS; i++) through(s, "question");
  save(s, "triage", guarded("v2, by the lead"), LEAD);
  for (let i = 0; i < MIN_RUNS - 1; i++) through(s, "bug");
  assert.deepEqual(guardLive(ctx(s)), [], `judged only after ${MIN_RUNS} finished runs`);
  through(s, "bug");
  const [broke] = guardLive(ctx(s));
  assert.equal(broke?.to, 1, "the lead's version is put back to its parent");
  assert.equal(liveVersion(s.db, "triage")?.version, 1);
  assert.deepEqual(guardLive(ctx(s)), [], "judged once");
  assert.ok(s.db.prepare("SELECT 1 FROM events WHERE kind = 'flow_guardrail_broken'").get());

  save(s, "triage", guarded("v3, by the person"));
  for (let i = 0; i < MIN_RUNS; i++) through(s, "bug");
  const [kept] = guardLive(ctx(s));
  assert.equal(kept?.to, null, "the person's version stays live");
  assert.equal(liveVersion(s.db, "triage")?.version, 3);
});

test("a try sends a share of new runs to a candidate by run id, compares the two, and stops a candidate that breaks a guardrail", () => {
  const s = fresh();
  const path = join(s.w.home.root, "config.json");
  writeFileSync(path, JSON.stringify({ ...(existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}), autonomyMax: 4 }));
  const guarded = (title: string) =>
    ({ ...TRIAGE, title, goal: { ...TRIAGE.goal, guardrails: [{ name: "bugs", ends: ["fixed"], want: "low", limit: 0.5 }] } }) as Doc;
  save(s, "triage", guarded("v1"));
  saveWorkflow(s.db, s.w.home, LEAD, "triage", guarded("v2, by the lead"), { why: "a sharper triage", draft: true });
  assert.throws(() => startTry(s.db, s.w.home, LEAD, "triage", 2, 60, "x"), /1 to 50/);
  assert.throws(() => startTry(s.db, s.w.home, LEAD, "triage", 1, 20, "x"), /live already/);
  startTry(s.db, s.w.home, LEAD, "triage", 2, 50, "a sharper triage finds more bugs");
  assert.equal(versionFor(s.db, "triage", "wr-abc123"), versionFor(s.db, "triage", "wr-abc123"), "a run id always falls the same way");

  // The candidate's runs find bugs; the live version's answer questions.
  const by = { live: 0, tried: 0 };
  for (let i = 0; i < 200 && !(by.live >= MIN_RUNS && by.tried >= MIN_RUNS); i++) {
    const r = startRun(ctx(s), ME, "triage", { title: `report ${i}` });
    const v = run(s, r.id).version;
    const result = v === 2 ? "bug" : "question";
    handBack(s, ticketOf(s, r.id, "triage"), `Read it.\n\nResult: ${result}`);
    advanceAll(ctx(s));
    handBack(s, ticketOf(s, r.id, v === 2 ? "fix" : "answer"), "Done.");
    advanceAll(ctx(s));
    by[v === 2 ? "tried" : "live"]++;
    if (by.live < MIN_RUNS || by.tried < MIN_RUNS) assert.deepEqual(guardTries(ctx(s)), [], "judged only once each side has enough runs");
  }
  assert.ok(by.live >= MIN_RUNS && by.tried >= MIN_RUNS, "both versions took runs");
  const t = tries.open(s.db, "triage") as tries.TryRow;
  const cmp = compare(s.db, t);
  assert.deepEqual([cmp.enough, cmp.broke], [true, ["bugs"]]);
  assert.match(compareText(cmp), /v2 broke bugs, which v1 kept/);
  const [stopped] = guardTries(ctx(s));
  assert.equal(stopped?.try.version, 2);
  assert.equal(tries.open(s.db, "triage"), undefined, "Radar stopped the lead's try");
  assert.equal(tries.of(s.db, "triage")[0]?.ended, "guardrail");
  assert.equal(versionFor(s.db, "triage", "wr-abc123"), null, "new runs take live again");
  assert.equal(liveVersion(s.db, "triage")?.version, 1, "live never moved");

  // Promoting the candidate ends its try as promoted; stopping needs a try.
  startTry(s.db, s.w.home, ME, "triage", 2, 20, "once more, by the person");
  promote(s.db, s.w.home, ME, "triage", 2, "it reads better");
  assert.equal(tries.of(s.db, "triage")[0]?.ended, "promoted");
  assert.throws(() => stopTry(s.db, LEAD, "triage", "done"), /no try under way/);
});

test("the editor on the Flow page: each change applied and checked by the server with nothing saved, then saved as one version", async () => {
  const s = fresh();
  const call = async (method: string, path: string, body: Record<string, unknown> = {}) => {
    for (const r of FLOW_ROUTES) {
      if (r.method !== method) continue;
      const m = typeof r.path === "string" ? (r.path === path ? [] : null) : new RegExp(`^(?:${r.path.source})$`).exec(path)?.slice(1);
      if (m)
        return r.handle({
          c: { db: s.db, home: s.w.home } as never,
          actor: "human:sam via ui",
          params: m,
          query: {},
          body: async () => body,
        } as never);
    }
    throw new Error(`no route ${method} ${path}`);
  };
  save(s, "triage", TRIAGE);
  type Applied = {
    ok: boolean;
    error?: string;
    from: number;
    doc: Doc;
    did: string[];
    problems: { path: string; level: string }[];
    ports: Record<string, { outcomes: string[]; open: boolean }>;
  };
  const ops = [
    { op: "add", id: "notify", node: { type: "core/script@1", params: { role: "lead", commands: ["echo fixed"] } } },
    { op: "connect", from: "fix.done", to: "notify" },
  ];
  const half = (await call("POST", "/api/flows/apply", { name: "triage", ops })) as Applied;
  assert.equal(half.ok, true);
  assert.equal(half.from, 1);
  assert.deepEqual(half.did.length, 2);
  assert.ok(half.ports.triage?.outcomes.includes("bug"), "a node's results are its handles");
  assert.equal(half.ports.notify?.open, true, "a script takes any named input");
  assert.ok(
    half.problems.some((p) => p.path.startsWith("nodes.notify") && p.level === "warning"),
    "its outcomes lead nowhere yet",
  );
  assert.equal(liveVersion(s.db, "triage")?.version, 1, "nothing is saved");
  const refused = (await call("POST", "/api/flows/apply", {
    name: "triage",
    ops: [{ op: "connect", from: "nope.done", to: "fix" }],
  })) as Applied;
  assert.equal(refused.ok, false);
  const all = [...ops, { op: "end", from: "notify.done", end: "fixed" }, { op: "unend", from: "fix.done", end: "fixed" }];
  const whole = (await call("POST", "/api/flows/apply", { name: "triage", ops: all })) as Applied;
  assert.deepEqual(whole.doc.ends.fixed, ["notify.done"]);
  const saved = (await call("POST", "/api/flows/triage/edit", { ops: all, why: "tell the team", base: 1 })) as {
    ok: boolean;
    version: number;
  };
  assert.deepEqual([saved.ok, saved.version], [true, 2]);
  const stale = (await call("POST", "/api/flows/triage/edit", { ops: [{ op: "set", path: "title", value: "x" }], why: "x", base: 1 })) as {
    ok: boolean;
  };
  assert.equal(stale.ok, false, "a change from an older version than the newest is refused");
});
