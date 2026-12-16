// Composing flows (src/flows/), driven through the real tickets, hand-back and asks by the simulator: parallel steps and
// their joins, ask steps and their timeouts, typed outputs and inputs passed as templates (a missing value stops the
// run), retries, visit limits and `otherwise`, one step budget for a whole tree of runs, resuming a stuck run, pinned
// versions, triggers on events and schedules (deduped, never from a flow's own work, held at their daily most), and
// the person's lock.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import * as runs from "../src/flows/data/flow-runs.ts";
import * as steps from "../src/flows/data/flow-steps.ts";
import { advanceFlows, outputOf, resumeRun, startRun } from "../src/flows/engine.ts";
import { type FlowBody, gaps, getFlow, type Step, setFlow, setLocked } from "../src/flows/flows.ts";
import { fireTriggers, matches } from "../src/flows/triggers.ts";
import { FLOW_ROUTES } from "../src/flows/web.ts";
import { answerAsk, getAsk } from "../src/inbox/asks.ts";
import { loadModules } from "../src/lib/modules.ts";
import { local } from "../src/lib/time.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { finish } from "../src/tasks/finish.ts";
import { claim, createTicket, getTicket, setStatus } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const ME = "human:sam";
const LEAD = "agent:lead";
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
  loadModules(MODULES);
});

const fresh = () => {
  sim = new Sim({ start: "2026-12-10T09:00:00Z" });
  return sim;
};
const handBack = (s: Sim, id: string, handoff: string) => {
  claim(s.db, "conductor", id, `sim-${id}`, 3_600_000);
  finish(s.wc, `agent:worker-${id}`, id, s.get(id).claim_epoch, "review", { handoff });
};
const done = (s: Sim, id: string) => {
  claim(s.db, "conductor", id, `sim-${id}`, 3_600_000);
  finish(s.wc, `agent:worker-${id}`, id, s.get(id).claim_epoch, "done", { handoff: "Done." });
};
const current = (s: Sim, run: string) => steps.current(s.db, run);
const ticketOf = (s: Sim, run: string) => current(s, run)?.ticket as string;
const branches = (s: Sim, run: string) =>
  Object.fromEntries(steps.branchesOf(s.db, current(s, run)?.id as number).map((b) => [b.branch, b]));
/** A research ticket step (or branch, which ignores `on`). */
const research = (title: string, extra: Partial<Step> = {}): Step => ({ ticket: { title, repo: null }, on: {}, ...extra });

test("a parallel step starts every branch, waits for all:done, and passes each branch's handoff on", () => {
  const s = fresh();
  setFlow(
    s.db,
    s.w.home,
    ME,
    "both",
    {
      title: "Docs and tests at once",
      about: "",
      start: "work",
      steps: {
        work: {
          parallel: { docs: research("Docs: {title}"), tests: research("Tests: {title}") },
          on: { "all:done": "review", "any:cancelled": "end:dropped" },
        },
        review: research("Review {title}: {steps.work.docs.ticket} and {steps.work.tests.ticket}", { on: { done: "end:ok" } }),
      },
    },
    "both at once",
  );
  const run = startRun(s.db, ME, "both", { title: "Saved carts" });
  const b = branches(s, run.id);
  assert.deepEqual(Object.keys(b), ["docs", "tests"]);
  assert.equal(getTicket(s.db, b.docs?.ticket as string)?.title, "Docs: Saved carts");
  done(s, b.docs?.ticket as string);
  assert.equal(advanceFlows(s.db), 0, "one branch done isn't all:done");
  done(s, b.tests?.ticket as string);
  assert.equal(advanceFlows(s.db), 1);
  const review = getTicket(s.db, ticketOf(s, run.id));
  assert.equal(review?.title, `Review Saved carts: ${b.docs?.ticket} and ${b.tests?.ticket}`);
});

test("a parallel step leaves on any:cancelled at once: the other branch's waiting ticket is cancelled, its flow stopped", () => {
  const s = fresh();
  setFlow(
    s.db,
    s.w.home,
    ME,
    "slow",
    { title: "Slow", about: "", start: "a", steps: { a: research("Slow", { on: { done: "end:ok" } }) } },
    "x",
  );
  setFlow(
    s.db,
    s.w.home,
    ME,
    "race",
    {
      title: "Race",
      about: "",
      start: "work",
      steps: {
        work: {
          parallel: { fast: research("Fast"), other: { flow: "slow" } },
          on: { "any:cancelled": "end:dropped", "all:over": "end:ok" },
        },
      },
    },
    "x",
  );
  const run = startRun(s.db, ME, "race", { title: "t" });
  const b = branches(s, run.id);
  const child = runs.get(s.db, b.other?.child as string);
  assert.equal(child?.status, "running");
  setStatus(s.db, ME, b.fast?.ticket as string, "cancelled");
  advanceFlows(s.db);
  assert.equal(runs.get(s.db, run.id)?.exit, "dropped");
  assert.equal(runs.get(s.db, child?.id as string)?.status, "stopped", "the branch's flow is stopped");
  const slowTicket = steps.ofRun(s.db, child?.id as string)[0]?.ticket as string;
  assert.equal(s.get(slowTicket).status, "todo", "a stopped flow's tickets are left as they are");
});

test("an ask step leaves by the option chosen, and the answer goes into the next step's brief; unanswered, it times out", () => {
  const s = fresh();
  const body: FlowBody = {
    title: "Ship it?",
    about: "",
    start: "ask",
    steps: {
      ask: {
        ask: {
          question: "Ship {title}?",
          options: [
            { state: "ship", choice: "Ship it" },
            { state: "hold", choice: "Hold" },
          ],
          recommend: "ship",
        },
        on: { ship: "go", hold: "end:held", "timed-out": "end:no-answer" },
      },
      go: research("Ship {title}", { on: { done: "end:shipped" } }),
    },
  };
  setFlow(s.db, s.w.home, LEAD, "gate", body, "a person decides");
  const run = startRun(s.db, LEAD, "gate", { title: "v2" });
  const ask = getAsk(s.db, current(s, run.id)?.ask as string);
  assert.equal(ask?.question, "Ship v2?");
  assert.equal(ask?.for_whom, "person", "the lead's run asks the person, who alone answers it");
  assert.equal(ask?.recommend, 0);
  assert.throws(() => answerAsk(s.db, LEAD, ask?.id as string, { choice: 0 }), /person's inbox/);
  answerAsk(s.db, ME, ask?.id as string, { choice: 0, text: "go ahead" });
  advanceFlows(s.db);
  assert.match(getTicket(s.db, ticketOf(s, run.id))?.brief ?? "", /answered "Ship v2\?": Ship it\. go ahead/);

  const again = startRun(s.db, LEAD, "gate", { title: "v3" });
  const open = current(s, again.id)?.ask as string;
  s.advance("48h");
  assert.equal(advanceFlows(s.db), 0);
  s.advance("24h");
  advanceFlows(s.db);
  assert.equal(runs.get(s.db, again.id)?.exit, "no-answer", "an ask waits 3 days unless it says");
  assert.equal(getAsk(s.db, open)?.status, "withdrawn", "the question is withdrawn as the flow moves on");
});

test("outputs: a worker's JSON block is read as typed values later steps use; none is no-output; a missing value stops the run", () => {
  assert.deepEqual(outputOf('Found it.\n\n```json\n{"severity": "high", "files": ["a.ts"]}\n```', { severity: "string", files: "list" }), {
    severity: "high",
    files: ["a.ts"],
  });
  assert.equal(outputOf('{"severity": 3}', { severity: "string" }), null);
  const s = fresh();
  setFlow(
    s.db,
    s.w.home,
    ME,
    "sev",
    {
      title: "By severity",
      about: "",
      start: "triage",
      steps: {
        triage: research("Triage {title}", { output: { severity: "string" }, on: { "no-output": "end:unread", "handed-back": "fix" } }),
        fix: research("Fix ({steps.triage.severity}): {title}", { on: { done: "end:ok" } }),
      },
    },
    "x",
  );
  const run = startRun(s.db, ME, "sev", { title: "crash" });
  assert.match(getTicket(s.db, ticketOf(s, run.id))?.brief ?? "", /one JSON block[\s\S]*"severity"[\s\S]*`severity`: text/);
  handBack(s, ticketOf(s, run.id), 'It crashes on empty carts.\n\n```json\n{"severity": "high"}\n```');
  advanceFlows(s.db);
  assert.equal(getTicket(s.db, ticketOf(s, run.id))?.title, "Fix (high): crash");
  assert.deepEqual(steps.ofRun(s.db, run.id)[0]?.output, { severity: "high" }, "the output is kept as the step leaves");

  const none = startRun(s.db, ME, "sev", { title: "slow" });
  handBack(s, ticketOf(s, none.id), "Couldn't tell.");
  advanceFlows(s.db);
  assert.equal(runs.get(s.db, none.id)?.exit, "unread", "no-output comes before handed-back, as written");

  setFlow(
    s.db,
    s.w.home,
    ME,
    "skip",
    {
      title: "Reads a value never reported",
      about: "",
      start: "a",
      steps: {
        a: research("A", { output: { n: "number" }, on: { "handed-back": "b" } }),
        b: research("B {steps.a.n}", { on: { done: "end:ok" } }),
      },
    },
    "x",
  );
  const miss = startRun(s.db, ME, "skip", { title: "t" });
  handBack(s, ticketOf(s, miss.id), "No number.");
  advanceFlows(s.db);
  assert.equal(runs.get(s.db, miss.id)?.status, "stuck");
  assert.match(runs.get(s.db, miss.id)?.why ?? "", /\{steps\.a\.n\} has no value yet/);
});

test("inputs: a flow's named values, given at the start or by the step that runs it, with defaults; a missing one is refused", () => {
  const s = fresh();
  setFlow(
    s.db,
    s.w.home,
    ME,
    "notify",
    {
      title: "Tell someone",
      about: "",
      start: "a",
      inputs: { who: { about: "who to tell" }, how: { default: "email" } },
      steps: { a: research("Tell {input.who} by {input.how}", { on: { done: "end:told" } }) },
    },
    "x",
  );
  assert.throws(() => startRun(s.db, ME, "notify", { title: "t" }), /give input who \(who to tell\)/);
  const run = startRun(s.db, ME, "notify", { title: "t", input: { who: "Sam" } });
  assert.equal(getTicket(s.db, ticketOf(s, run.id))?.title, "Tell Sam by email");
  assert.throws(
    () =>
      setFlow(
        s.db,
        s.w.home,
        ME,
        "outer",
        { title: "O", about: "", start: "n", steps: { n: { flow: "notify", on: { told: "end:ok" } } } },
        "x",
      ),
    /give input who/,
  );
  setFlow(
    s.db,
    s.w.home,
    ME,
    "outer",
    { title: "O", about: "", start: "n", steps: { n: { flow: "notify", input: { who: "{title} owners" }, on: { told: "end:ok" } } } },
    "x",
  );
  const outer = startRun(s.db, ME, "outer", { title: "Billing" });
  const child = runs.get(s.db, current(s, outer.id)?.child as string);
  assert.deepEqual(child?.input, { how: "email", who: "Billing owners" });
});

test("retry runs a step again with new work; maxVisits sends the visit past it to limit; otherwise catches the rest", () => {
  const s = fresh();
  setFlow(
    s.db,
    s.w.home,
    ME,
    "tries",
    {
      title: "Tries",
      about: "",
      start: "a",
      steps: {
        a: research("A", { retry: { on: ["cancelled"], max: 2 }, on: { done: "b", cancelled: "end:gave-up" } }),
        b: research("B", { results: ["again"], maxVisits: 2, on: { again: "b", limit: "end:enough", otherwise: "end:other" } }),
      },
    },
    "x",
  );
  const run = startRun(s.db, ME, "tries", { title: "t" });
  const seen = new Set<string>();
  for (let i = 0; i < 3; i++) {
    const t = ticketOf(s, run.id);
    assert.ok(!seen.has(t), "each try is a new ticket");
    seen.add(t);
    setStatus(s.db, ME, t, "cancelled");
    advanceFlows(s.db);
  }
  assert.equal(runs.get(s.db, run.id)?.exit, "gave-up", "two retries, then the exit");
  assert.equal(s.count("flow_retried"), 2);

  const loop = startRun(s.db, ME, "tries", { title: "u" });
  done(s, ticketOf(s, loop.id));
  advanceFlows(s.db);
  handBack(s, ticketOf(s, loop.id), "Result: again");
  advanceFlows(s.db);
  handBack(s, ticketOf(s, loop.id), "Result: again");
  advanceFlows(s.db);
  assert.equal(runs.get(s.db, loop.id)?.exit, "enough", "the third visit to b leaves by limit");

  const other = startRun(s.db, ME, "tries", { title: "v" });
  done(s, ticketOf(s, other.id));
  advanceFlows(s.db);
  done(s, ticketOf(s, other.id));
  advanceFlows(s.db);
  assert.equal(runs.get(s.db, other.id)?.exit, "other", "done has no exit of its own: otherwise takes it");
});

test("one step budget for a whole tree; a stuck run resumes once fixed, at its step or another, on the newest version", () => {
  const s = fresh();
  const loop = (name: string, max: number): FlowBody => ({
    title: name,
    about: "",
    start: "a",
    maxSteps: max,
    steps: { a: research("A", { on: { done: "a", cancelled: "end:x" } }) },
  });
  setFlow(s.db, s.w.home, ME, "inner", loop("inner", 25), "x");
  setFlow(
    s.db,
    s.w.home,
    ME,
    "top",
    { title: "Top", about: "", start: "i", maxSteps: 3, steps: { i: { flow: "inner", on: { x: "end:x", stuck: "end:stuck" } } } },
    "x",
  );
  const run = startRun(s.db, ME, "top", { title: "t" });
  const child = current(s, run.id)?.child as string;
  // The top run's step, then the child's two: the third the child would enter is past the top's 3.
  for (let i = 0; i < 2; i++) {
    done(s, ticketOf(s, child));
    advanceFlows(s.db);
  }
  assert.equal(runs.get(s.db, child)?.status, "stuck");
  assert.match(runs.get(s.db, child)?.why ?? "", /its top run fr-[a-z0-9]+ entered 3 steps in all/);
  assert.equal(runs.get(s.db, run.id)?.exit, "stuck");

  setFlow(s.db, s.w.home, ME, "fails", { title: "F", about: "", start: "a", steps: { a: research("A", { on: { done: "end:ok" } }) } }, "x");
  const f = startRun(s.db, ME, "fails", { title: "t" });
  setStatus(s.db, ME, ticketOf(s, f.id), "cancelled");
  advanceFlows(s.db);
  assert.equal(runs.get(s.db, f.id)?.status, "stuck");
  assert.throws(() => resumeRun(s.db, ME, f.id, { why: "" }), /say why/);
  setFlow(
    s.db,
    s.w.home,
    ME,
    "fails",
    { title: "F", about: "", start: "a", steps: { a: research("A2", { on: { done: "end:ok", cancelled: "end:dropped" } }) } },
    "cancelled needs an exit",
  );
  resumeRun(s.db, ME, f.id, { why: "added the exit", latest: true });
  const again = runs.get(s.db, f.id);
  assert.equal(again?.status, "running");
  assert.equal(again?.version, 2);
  assert.equal(getTicket(s.db, ticketOf(s, f.id))?.title, "A2");
  setStatus(s.db, ME, ticketOf(s, f.id), "cancelled");
  advanceFlows(s.db);
  assert.equal(runs.get(s.db, f.id)?.exit, "dropped");
});

test("a top run fixes the versions of the flows it runs: a change made since never reaches it", () => {
  const s = fresh();
  setFlow(
    s.db,
    s.w.home,
    ME,
    "child",
    { title: "C", about: "", start: "a", steps: { a: research("v1", { on: { done: "end:ok" } }) } },
    "x",
  );
  setFlow(
    s.db,
    s.w.home,
    ME,
    "parent",
    {
      title: "P",
      about: "",
      start: "w",
      steps: { w: research("wait", { on: { done: "c" } }), c: { flow: "child", on: { ok: "end:ok" } } },
    },
    "x",
  );
  const run = startRun(s.db, ME, "parent", { title: "t" });
  assert.deepEqual(run.pins, { child: 1 });
  setFlow(
    s.db,
    s.w.home,
    ME,
    "child",
    { title: "C", about: "", start: "a", steps: { a: research("v2", { on: { done: "end:ok" } }) } },
    "y",
  );
  done(s, ticketOf(s, run.id));
  advanceFlows(s.db);
  const child = current(s, run.id)?.child as string;
  assert.equal(getTicket(s.db, ticketOf(s, child))?.title, "v1");
});

test("triggers: an event that matches starts one run, never from a flow's own tickets; a schedule fires once when due; both cap a day", () => {
  assert.equal(matches({ labels: "report" }, { labels: ["bug", "report"] }), true);
  assert.equal(matches({ title: "~^Crash" }, { title: "Crash on login" }), true);
  assert.equal(matches({ repo: ["a", "b"] }, { repo: "c" }), false);
  const s = fresh();
  setFlow(
    s.db,
    s.w.home,
    LEAD,
    "reports",
    {
      title: "Reports",
      about: "",
      start: "t",
      steps: { t: { ticket: { title: "Triage {title}", repo: null, labels: ["report"] }, on: { done: "end:ok" } } },
      triggers: [{ event: "created", where: { labels: "report" }, title: "{event.title}", max: 2 }],
    },
    "every report",
  );
  assert.deepEqual(fireTriggers(s.db), [], "the first read only marks where it starts");
  createTicket(s.db, ME, { title: "Old", labels: ["report"] });
  createTicket(s.db, ME, { title: "Other", labels: ["feature"] });
  const started = fireTriggers(s.db);
  assert.equal(started.length, 1);
  const r = runs.get(s.db, started[0] as string);
  assert.equal(r?.title, "Old");
  assert.equal(r?.by, LEAD, "started as whoever saved the trigger");
  assert.equal(r?.trigger, "reports#1");
  assert.deepEqual(fireTriggers(s.db), [], "one event, one run; and the run's own ticket (labelled report) starts nothing");
  for (const t of ["B", "C", "D"]) createTicket(s.db, ME, { title: t, labels: ["report"] });
  assert.equal(fireTriggers(s.db).length, 1, "max 2 a day");
  assert.equal(s.count("flow_trigger_limited"), 1);
  createTicket(s.db, ME, { title: "E", labels: ["report"] });
  fireTriggers(s.db);
  assert.equal(s.count("flow_trigger_limited"), 1, "the lead hears it once a day");

  setFlow(
    s.db,
    s.w.home,
    ME,
    "weekly",
    {
      title: "Weekly",
      about: "",
      start: "t",
      steps: { t: research("Report for {title}", { on: { done: "end:ok" } }) },
      triggers: [{ schedule: { every: "7d" }, title: "week of {now}" }],
    },
    "x",
  );
  fireTriggers(s.db);
  s.advance("144h");
  assert.deepEqual(fireTriggers(s.db), []);
  s.advance("360h");
  const w = fireTriggers(s.db);
  assert.equal(w.length, 1, "missed times fire once, not once each");
  assert.equal(runs.get(s.db, w[0] as string)?.title, `week of ${local(s.now(), "date")}`);
  s.advance("168h");
  assert.deepEqual(fireTriggers(s.db), [], "it skips while its last run is still going");
  assert.equal(s.count("flow_trigger_skipped"), 1);
});

test("a locked flow is the person's: the lead can't change it, nor lock it, in code or in the shell", () => {
  const s = fresh();
  const body: FlowBody = { title: "F", about: "", start: "a", steps: { a: research("A", { on: { done: "end:ok" } }) } };
  setFlow(s.db, s.w.home, LEAD, "f", body, "x");
  assert.throws(() => setLocked(s.db, LEAD, "f", true), /locking a flow is the person's/);
  setLocked(s.db, ME, "f", true);
  assert.throws(() => setFlow(s.db, s.w.home, LEAD, "f", { ...body, title: "G" }, "x"), /locked/);
  startRun(s.db, LEAD, "f", { title: "starting it is still the lead's" });
  setFlow(s.db, s.w.home, ME, "f", { ...body, title: "G" }, "the person may");
  const bash = (command: string) =>
    decide({ tool: "bash", name: "Bash", input: { command }, cwd: "/tmp" }, loadRole(s.w.home, "lead"), s.w.home, { stage: null }).allow;
  assert.equal(bash("radar flow unlock f"), false);
  assert.equal(bash("radar flow show f"), true);
});

test("what a composed flow may say is checked, and endings with no exit are named", () => {
  const s = fresh();
  const bad = (b: Partial<FlowBody>, re: RegExp) =>
    assert.throws(() => setFlow(s.db, s.w.home, ME, "x", { title: "X", about: "", start: "a", ...b } as FlowBody, "x"), re);
  bad({ steps: { a: { parallel: { one: research("A") }, on: { "all:done": "end:ok" } } } }, /two branches or more/);
  bad(
    { steps: { a: { parallel: { one: research("A"), two: research("B") }, on: { "all:merged-ish": "end:ok" } } } },
    /never in state all:merged-ish/,
  );
  bad({ steps: { a: { ask: { question: "?", options: [] }, on: { yes: "end:ok" } } } }, /1 to 9 options/);
  bad(
    { steps: { a: research("{steps.b.nope}", { on: { done: "end:ok" } }), b: research("B", { on: { done: "end:ok" } }) } },
    /b has result, state, ticket/,
  );
  bad({ steps: { a: research("{input.who}", { on: { done: "end:ok" } }) } }, /has no input who/);
  bad({ steps: { a: research("A", { retry: { on: ["merged"], max: 9 }, on: { done: "end:ok" } }) } }, /retry's max is 1 to 5/);
  bad({ steps: { a: research("A", { maxVisits: 2, on: { done: "end:ok" } }) } }, /needs a limit exit/);
  bad({ steps: { a: research("A", { on: { done: "end:ok" } }) }, triggers: [{ title: "t" }] }, /a schedule or an event/);
  bad(
    { steps: { a: research("A", { on: { done: "end:ok" } }) }, triggers: [{ event: "flow_ended", where: { flow: "x" }, title: "t" }] },
    /from its own runs/,
  );
  const f: FlowBody = {
    title: "G",
    about: "",
    start: "a",
    steps: {
      a: research("A", { on: { done: "b" } }),
      b: { ask: { question: "?", options: [{ state: "y", choice: "Yes" }] }, on: { y: "end:ok", otherwise: "end:no" } },
    },
  };
  assert.deepEqual(gaps(s.db, "g", f), ["a: no exit for cancelled"]);
  assert.ok(getFlow(s.db, "g") === null);
});

test("the Flow page saves, starts, locks and stops through its routes", async () => {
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
  const body = JSON.stringify({
    title: "F",
    about: "",
    start: "a",
    steps: { a: { ticket: { title: "A {title}", repo: null }, on: { done: "end:ok" } } },
  });
  await assert.rejects(call("PATCH", "/api/flows/f", { body, why: "" }), /say why/);
  const saved = (await call("PATCH", "/api/flows/f", { body, why: "from the page" })) as { version: number; gaps: string[] };
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.gaps, ["a: no exit for cancelled"]);
  const run = (await call("POST", "/api/flows/f/start", { title: "x" })) as { id: string };
  assert.equal(getTicket(s.db, ticketOf(s, run.id))?.title, "A x");
  await assert.rejects(call("POST", "/api/flows/f/lock", { locked: true }, LEAD), /the person's/);
  await call("POST", "/api/flows/f/lock", { locked: true });
  const view = (await call("GET", "/api/flows")) as { flows: { locked: boolean }[] };
  assert.equal(view.flows[0]?.locked, true);
  await call("POST", `/api/flow-runs/${run.id}/stop`, { why: "not needed" });
  assert.equal(runs.get(s.db, run.id)?.status, "stopped");
});
