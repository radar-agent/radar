// The online scorecard (src/evals/scorecard.ts): production runs folded per role × task type × configuration from the
// ledger and the event log; and the evals module that offers it, loaded and taken out.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { resolve } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { MODULES } from "../src/cli/modules.ts";
import { operatingSection } from "../src/context/compile.ts";
import { event } from "../src/data/db.ts";
import * as requests from "../src/data/tables/requests.ts";
import * as usage from "../src/data/tables/usage.ts";
import * as workers from "../src/data/tables/workers.ts";
import { scorecard, scorecardText, taskType } from "../src/evals/scorecard.ts";
import { loadModules } from "../src/lib/modules.ts";
import { addRepo } from "../src/pool/pool.ts";
import { TASK_KINDS } from "../src/tasks/kinds.ts";
import { createTicket, patchTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

const OPUS = "claude/subscription/opus@high";
const SONNET = "claude/subscription/sonnet@medium";
const T0 = Date.parse("2026-12-01T09:00:00Z");
let w: World;
beforeEach(() => {
  w = world();
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
});
afterEach(() => {
  w.cleanup();
  loadModules(MODULES);
});
after(() => loadModules(MODULES));

/** A finished run of a new ticket on `route`: its minutes, tokens and dollars, and how it ended. */
function ran(o: {
  title: string;
  labels?: string[];
  route: string;
  at: number;
  minutes: number;
  tokens: number;
  usd?: number;
  outcome: string;
}) {
  const t = createTicket(w.db, "human:me", { title: o.title, repo: "clone", labels: o.labels ?? [] });
  const ended = o.at + o.minutes * 60_000;
  workers.insert(w.db, { ticket: t.id, epoch: 1, cwd: w.dir, started_at: o.at, ended_at: ended, outcome: o.outcome, route: o.route });
  requests.insert(w.db, { at: o.at + 1000, seq: 1, harness: "claude", ticket: t.id, epoch: 1, input: o.tokens, output: 0 });
  if (o.usd) usage.insert(w.db, { at: o.at + 1000, harness: "claude", role: "coder", ticket: t.id, cost_usd: o.usd });
  return t.id;
}

test("task types: a module's kind first, then the stage, labels, a conventional title, then the ticket's own work", () => {
  const t = (o: { labels?: string[]; title?: string; repo?: string | null; stage?: string | null; role?: string | null }) =>
    taskType({ id: "rd-1", title: o.title ?? "Retry on 503", labels: o.labels ?? [], repo: o.repo === undefined ? "app" : o.repo, ...o });
  // A stage that isn't a ticket's own work is its own kind, whatever the ticket says.
  assert.equal(t({ stage: "pr-round", labels: ["docs"] }), "pr-round");
  assert.equal(t({ stage: "stepback", title: "fix: retry on 503" }), "stepback");
  assert.equal(t({ stage: "plan" }), "plan");
  // Without a stage, the one whose role the run is.
  assert.equal(t({ stage: null, role: "shepherd" }), "pr-round");
  // A ticket's own work: its labels, then a conventional title, then build in a repo or research outside one.
  assert.equal(t({ stage: "build", labels: ["documentation"], title: "Explain retries" }), "docs");
  assert.equal(t({ stage: "build", title: "fix(api): retry on 503" }), "fix");
  assert.equal(t({ stage: "build", title: "Docs: the retry setting" }), "docs");
  assert.equal(t({ stage: "build" }), "build");
  assert.equal(t({}), "build", "a run in a repo with nothing else to go on is a build");
  assert.equal(t({ repo: null, title: "Which queue library?" }), "research");
  assert.equal(t({ repo: null, labels: ["docs"], title: "Write up the retry policy" }), "docs");

  // A module that knows a ticket's kind is asked first; one that has no answer, or throws, is passed over.
  loadModules([
    ...MODULES,
    {
      id: "kinds-test",
      doc: "a ticket's kind, from its key",
      register: () =>
        TASK_KINDS.add(
          {
            id: "broken",
            kindOf: () => {
              throw new Error("no");
            },
          },
          { id: "keys", kindOf: (q) => (q.id === "rd-9" ? "migration" : null) },
        ),
    },
  ]);
  assert.equal(taskType({ id: "rd-9", title: "fix: retry", labels: ["bug"], repo: "app", stage: "build" }), "migration");
  assert.equal(taskType({ id: "rd-1", title: "fix: retry", labels: [], repo: "app", stage: "build" }), "fix");
});

test("the scorecard folds runs per role × type × configuration: handed back, tickets done, rounds, tokens, cost, time", () => {
  const a = ran({ title: "docs: retries", route: OPUS, at: T0, minutes: 30, tokens: 400_000, usd: 3, outcome: "review" });
  ran({ title: "docs: backoff", route: OPUS, at: T0 + 3600_000, minutes: 20, tokens: 200_000, usd: 1, outcome: "failed" });
  const stopped = ran({ title: "docs: jitter", route: OPUS, at: T0 + 7200_000, minutes: 1, tokens: 1000, outcome: "todo" });
  event(w.db, "agent:conductor", "released", stopped, { epoch: 1, to: "todo", attempts: 0 });
  const b = ran({ title: "docs: timeouts", route: SONNET, at: T0, minutes: 10, tokens: 90_000, outcome: "done" });
  ran({ title: "fix: 503s", route: SONNET, at: T0, minutes: 12, tokens: 120_000, outcome: "review" });
  patchTicket(w.db, "human:me", b, { status: "done" });
  event(w.db, "agent:coder", "pr_round", a, {});
  event(w.db, "agent:coder", "pr_round", a, {});

  const rows = scorecard(w.db, 0);
  const row = (type: string, route: string) => rows.find((r) => r.type === type && r.route === route);
  assert.deepEqual(
    { ...row("docs", OPUS) },
    {
      role: "coder",
      type: "docs",
      route: OPUS,
      runs: 3,
      handedBack: 0.5,
      tickets: 3,
      done: 0,
      rounds: 2,
      stepBacks: 0,
      escalations: 0,
      tokens: 200_000,
      costUsd: 4 / 3,
      minutes: 20,
    },
  );
  assert.equal(row("docs", SONNET)?.done, 1);
  assert.equal(row("docs", SONNET)?.costUsd, 0, "a subscription run costs no dollars");
  assert.equal(row("fix", SONNET)?.runs, 1, "a fix is scored apart from docs");
  assert.deepEqual(
    scorecard(w.db, T0 + 3600_000).map((r) => r.runs),
    [2],
    "only runs that ended since",
  );
  assert.deepEqual(scorecard(w.db, 0, { role: "writer" }), []);

  const text = scorecardText(rows, "the start");
  assert.match(text, /Confounded/);
  assert.match(text, /stopped and requeued runs count neither way/);
  assert.match(text, /docs\s+claude\/subscription\/opus@high\s+3\s+50%\s+0\/3\s+2\s+0\s+200k\s+\$1\.33\s+20/);
});

test("a run ended by a usage limit counts neither way; one past its time limit counts against its model", () => {
  const release = (ticket: string, payload: object) =>
    event(w.db, "agent:conductor", "released", ticket, { epoch: 1, to: "todo", attempts: 0, ...payload });
  const at = (n: number) => ({ route: OPUS, at: T0 + n * 3600_000, minutes: 5, tokens: 1000 });
  ran({ title: "docs: retries", ...at(0), outcome: "review" });
  for (const n of [1, 2, 3])
    release(ran({ title: `docs: backoff ${n}`, ...at(n), outcome: "failed" }), { error: "you've hit your limit", agentDown: true });
  const handedBack = () => scorecard(w.db, 0).find((r) => r.route === OPUS)?.handedBack;
  assert.equal(handedBack(), 1, "three usage limits say nothing about the model");
  release(ran({ title: "docs: jitter", ...at(4), outcome: "failed" }), { error: "stopped: too long", agentDown: true, overTime: true });
  assert.equal(handedBack(), 0.5);
  release(ran({ title: "docs: timeouts", ...at(5), outcome: "failed" }), { error: "agent exited with code 1", attempts: 1 });
  assert.equal(handedBack(), 1 / 3, "a crash of its own still counts");
});

test("evals taken out: no scorecard command and nothing about it in Radar's manual", () => {
  assert.equal(resolve(commands(), ["eval", "scorecard"])?.command.name, "eval scorecard");
  assert.match(operatingSection(w.home), /radar eval scorecard/);
  loadModules(MODULES.filter((m) => m.id !== "evals"));
  assert.notEqual(resolve(commands(), ["eval", "scorecard"])?.command.name, "eval scorecard");
  assert.doesNotMatch(operatingSection(w.home), /scorecard/);
});
