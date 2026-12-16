// A/B tests on real work (src/evals/experiments.ts), driven through the real conductor by the simulator: an experiment
// starts once the configuration tried first has a baseline, a challenger gets some tickets (never one it already ran),
// a win becomes an applied change with its numbers, and the watch reverts it when its runs since fall short.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { afterEach, test } from "node:test";
import { parse } from "../src/cli/args.ts";
import { runIn } from "../src/cli/command.ts";
import type { Ctx } from "../src/cli/context.ts";
import { MODULES } from "../src/cli/modules.ts";
import { event } from "../src/data/db.ts";
import * as requests from "../src/data/tables/requests.ts";
import * as workers from "../src/data/tables/workers.ts";
import { armOf, explorationRuns, explorationUse, ranChallenger } from "../src/evals/arms.ts";
import { improve, improveTry } from "../src/evals/cli/improve.ts";
import { pin, setBudget } from "../src/evals/controls.ts";
import { type ScoredRun, scoredRuns } from "../src/evals/data/runs.ts";
import {
  type ArmStats,
  chance,
  evalsJob,
  MIN_JUDGED,
  runningExperiments,
  settleExperiments,
  standings,
  tryModels,
  verdict,
} from "../src/evals/experiments.ts";
import { inEffect, listImprovements } from "../src/evals/improve.ts";
import { parseRoute } from "../src/harness/routes.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { loadModules } from "../src/lib/modules.ts";
import { nowMs } from "../src/lib/time.ts";
import { variantPath } from "../src/roles/roles.ts";
import { patchTicket } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const OPUS = "claude/subscription/opus";
const SONNET = "claude/subscription/sonnet";
const ME = "human:sam";
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
  chance.draw = Math.random;
  loadModules(MODULES);
});

const routeOf = (s: Sim, id: string) =>
  (s.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC").get(id) as { route: string } | undefined)?.route;
const tags = (s: Sim, id: string) =>
  (s.db.prepare("SELECT payload FROM events WHERE kind = 'route_advised' AND ticket = ?").all(id) as { payload: string }[]).map(
    (r) => (JSON.parse(r.payload) as { tag?: { experiment: string; arm: string } }).tag,
  );

/** One docs ticket, started by the conductor, run for `minutes`, then handed back (or failed). Returns its id. */
async function docs(s: Sim, o: { minutes: number; fail?: boolean; labels?: string[] }): Promise<string> {
  const t = s.ticket(`docs: page ${nowMs()}`);
  patchTicket(s.db, ME, t.id, { labels: ["docs", ...(o.labels ?? [])] });
  assert.deepEqual(await s.tick(), [t.id]);
  s.advance(`${o.minutes}m`);
  s.end(t.id, o.fail ? { exit: 1, why: "tests failed", ms: o.minutes * 60_000 } : { done: true });
  if (o.fail) s.cancel(t.id);
  s.advance("1m");
  return t.id;
}

test("experiments: a baseline, then the challenger on some work, a win applied with its numbers, and the watch reverting it", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS, SONNET] } });
  // No baseline yet: no experiment, every docs ticket on the first configuration.
  chance.draw = () => 0;
  for (let i = 0; i < MIN_JUDGED; i++) assert.equal(routeOf(sim, await docs(sim, { minutes: 30 })), OPUS);
  assert.deepEqual(runningExperiments(sim.db), []);

  // With one, the next docs ticket starts a test, and the challenger runs it (the draw says so).
  const first = await docs(sim, { minutes: 10 });
  assert.equal(routeOf(sim, first), SONNET);
  const [exp] = runningExperiments(sim.db);
  assert.ok(exp);
  assert.deepEqual(tags(sim, first), [{ experiment: exp.experiment.id, arm: "challenger" }]);
  // The routing decision keeps the chance the challenger had: the coin, before Thompson sampling has runs to weigh.
  const chosen = sim.db.prepare("SELECT payload FROM events WHERE kind = 'route_chosen' AND ticket = ?").get(first) as { payload: string };
  assert.deepEqual((({ by, p, route, candidates }) => ({ by, p, route, candidates }))(JSON.parse(chosen.payload)), {
    by: "evals",
    p: 0.5,
    route: SONNET,
    candidates: [{ route: SONNET }, { route: OPUS }],
  });
  for (let i = 1; i < MIN_JUDGED; i++) assert.equal(routeOf(sim, await docs(sim, { minutes: 10 })), SONNET);
  // Work labelled no-experiment runs on the first configuration: the test's other arm.
  chance.draw = () => 0.99;
  for (let i = 0; i < MIN_JUDGED; i++) assert.equal(routeOf(sim, await docs(sim, { minutes: 30, labels: ["no-experiment"] })), OPUS);

  const settled = settleExperiments(sim.db, nowMs());
  assert.deepEqual(settled.won, [exp.experiment.id]);
  const applied = inEffect(sim.db, "coder", "docs");
  assert.equal(applied?.after, SONNET);
  assert.match(applied?.report ?? "", /handed back 6\/6 vs 6\/6 .*3\.0× faster/);
  assert.equal(routeOf(sim, await docs(sim, { minutes: 10, fail: true })), SONNET, "the change reaches work");

  // Its runs since fall well short of the test: the watch undoes it and says why.
  for (let i = 1; i < MIN_JUDGED; i++) await docs(sim, { minutes: 10, fail: true });
  assert.deepEqual(settleExperiments(sim.db, nowMs()).reverted, [applied?.id]);
  assert.equal(listImprovements(sim.db).find((i) => i.id === applied?.id)?.status, "reverted");
  assert.match(listImprovements(sim.db).find((i) => i.id === applied?.id)?.why ?? "", /handed back 0\/6 .* against 6\/6/);
  assert.equal(routeOf(sim, await docs(sim, { minutes: 30, labels: ["no-experiment"] })), OPUS);
  assert.deepEqual(
    checkInvariants(sim.db, 0).filter((v) => v.invariant.startsWith("improve")),
    [],
  );
});

test("experiments: no challenger for a pinned role, with no budget, or on a ticket the challenger already ran", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS, SONNET] } });
  chance.draw = () => 0;
  for (let i = 0; i < MIN_JUDGED; i++) await docs(sim, { minutes: 30 });
  pin(sim.db, ME, "coder", true);
  assert.equal(routeOf(sim, await docs(sim, { minutes: 30 })), OPUS);
  assert.deepEqual(runningExperiments(sim.db), []);
  pin(sim.db, ME, "coder", false);
  setBudget(sim.db, ME, { share: 0 });
  assert.equal(routeOf(sim, await docs(sim, { minutes: 30 })), OPUS);
  setBudget(sim.db, ME, { share: 0.1 });

  // A ticket the challenger ran that comes back runs on the first configuration.
  const t = sim.ticket("docs: the retry page");
  patchTicket(sim.db, ME, t.id, { labels: ["docs"] });
  await sim.tick();
  assert.equal(routeOf(sim, t.id), SONNET);
  sim.advance("10m");
  sim.end(t.id, { exit: 1, why: "tests failed", ms: 600_000 });
  sim.advance("2h");
  await sim.nextStart("3h");
  assert.equal(routeOf(sim, t.id), OPUS);
});

test("experiments: the hourly job settles at most once an hour", () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z" });
  assert.ok(evalsJob(sim.db, nowMs()));
  assert.equal(evalsJob(sim.db, nowMs() + 60_000), null);
  assert.ok(evalsJob(sim.db, nowMs() + 3_600_000));
});

const arm = (back: number, failed: number, o: Partial<ArmStats> = {}): ArmStats => ({
  route: "x",
  runs: back + failed,
  back,
  failed,
  tokens: 1_000_000,
  costUsd: 2,
  minutes: 20,
  ...o,
});

test("experiments: a win is no worse beyond the error bars and better by a fifth; a loss is clearly worse or no better", () => {
  assert.equal(verdict(arm(6, 0), arm(5, 0)).status, "running", "too few runs on the challenger");
  assert.equal(verdict(arm(6, 0), arm(6, 0, { tokens: 200_000 })).status, "won");
  assert.equal(verdict(arm(6, 0), arm(5, 1, { tokens: 200_000 })).status, "won", "one failure in six is inside the error bars");
  assert.equal(verdict(arm(12, 0), arm(1, 5, { tokens: 200_000 })).status, "lost", "cheap but clearly worse");
  assert.equal(verdict(arm(6, 0), arm(6, 0, { tokens: 900_000 })).status, "running", "not a fifth better on anything yet");
  assert.equal(verdict(arm(6, 0), arm(18, 0, { tokens: 900_000 })).status, "lost", "still no better after three times the runs");
});

const PI = "pi/openrouter/deepseek/deepseek-v4.1-flash";
const docsTicket = (s: Sim) => {
  const t = s.ticket(`docs: page ${nowMs()}`);
  patchTicket(s.db, ME, t.id, { labels: ["docs"] });
  return t.id;
};
/** A finished run of `ticket` on `route` the conductor started, recorded as it would be: its workers row, its tokens,
 *  and the advisor's `route_advised` event with the configuration it really got. */
function recorded(s: Sim, o: { ticket: string; route: string; tokens: number; arm?: string; experiment?: string; outcome?: string }) {
  const at = nowMs();
  workers.insert(s.db, {
    ticket: o.ticket,
    epoch: 1,
    cwd: "/tmp",
    started_at: at,
    ended_at: at + 600_000,
    outcome: o.outcome ?? "review",
    route: o.route,
  });
  requests.insert(s.db, { at: at + 1000, seq: 1, harness: "claude", ticket: o.ticket, epoch: 1, input: o.tokens, output: 0 });
  if (o.experiment)
    event(s.db, "conductor", "route_advised", o.ticket, {
      by: "evals",
      note: "",
      route: o.route,
      tag: { experiment: o.experiment, arm: o.arm ?? "challenger" },
    });
  s.advance("15m");
}

test("experiments: a run given to the challenger that started on another configuration counts as the incumbent's, never the challenger's", () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS, PI] }, catalog: { models: { [PI]: { enabled: true } } } });
  const s = sim;
  s.db
    .prepare(
      "INSERT INTO experiments (id, role, task_type, incumbent, challenger, status, started_at) VALUES ('exp-1', 'coder', 'docs', ?, ?, 'running', ?)",
    )
    .run(OPUS, PI, nowMs());
  const e = runningExperiments(s.db)[0]?.experiment;
  assert.ok(e);
  // The advisor meant this one for the challenger, but it started on Opus (OpenRouter was held).
  const fell = docsTicket(s);
  recorded(s, { ticket: fell, route: OPUS, tokens: 400_000, experiment: e.id });
  const ran = docsTicket(s);
  recorded(s, { ticket: ran, route: PI, tokens: 50_000, experiment: e.id });

  const runOf = (t: string) => scoredRuns(s.db, 0).find((r) => r.ticket === t);
  assert.equal(armOf(e, runOf(fell) as ScoredRun), "incumbent");
  assert.equal(armOf(e, runOf(ran) as ScoredRun), "challenger");
  const st = standings(s.db, e);
  assert.deepEqual([st.incumbent.runs, st.challenger.runs], [1, 1]);
  assert.deepEqual(
    explorationRuns(s.db, 0).map((r) => r.ticket),
    [ran],
    "only what ran on the challenger is exploration",
  );
  assert.deepEqual(
    explorationUse(s.db).map((u) => u.account),
    ["pi/openrouter"],
  );
  assert.equal(ranChallenger(s.db, e, fell), false, "the ticket can still be given to the challenger");
  assert.equal(ranChallenger(s.db, e, ran), true);
});

test("experiments: other configurations someone names are tried without a version of the role, and the winning list goes first", async () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS] }, catalog: { models: { [PI]: { enabled: true } } } });
  const s = sim;
  const cfg = s.c.cfg;
  const why = "docs pages are short; a smaller model may do";
  const refused = (o: Partial<Parameters<typeof tryModels>[4]>, actor = ME) =>
    assert.throws(() =>
      tryModels(s.db, s.w.home, cfg, actor, { role: "coder", routes: [parseRoute(PI)], type: "docs", hypothesis: why, ...o }),
    );
  refused({}, "agent:coder");
  refused({ hypothesis: "" });
  refused({ routes: [parseRoute(OPUS)] });
  refused({ routes: [parseRoute("pi/openrouter/some/model-nobody-enabled")] });

  // Through the command, as the person types it.
  const printed: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((x: string) => {
    printed.push(x);
    return true;
  }) as typeof process.stdout.write;
  const ctx = { db: s.db, home: s.w.home, cfg, log: s.c.log, actor: ME } as Ctx;
  try {
    assert.throws(() => runIn(improveTry, ctx, parse(["coder", "--models", PI, "--append-prompt", "x", "--why", why])), /on its own/);
    runIn(improveTry, ctx, parse(["coder", "--models", PI, "--type", "docs", "--why", why]));
  } finally {
    process.stdout.write = write;
  }
  assert.match(printed.join(""), /no version of the role is written/);
  const [x] = runningExperiments(s.db);
  assert.ok(x);
  assert.deepEqual(
    [x.experiment.kind, x.experiment.incumbent, x.experiment.challenger, x.experiment.task_type],
    ["route", OPUS, PI, "docs"],
  );

  chance.draw = () => 0;
  for (let i = 0; i < MIN_JUDGED; i++) {
    const id = await docs(s, { minutes: 10 });
    assert.equal(routeOf(s, id), PI, "the challenger isn't in the coder's list, and runs anyway");
    assert.deepEqual(tags(s, id), [{ experiment: x.experiment.id, arm: "challenger" }]);
  }
  assert.ok(!existsSync(variantPath(s.w.home, x.experiment.id)), "no copy of the role");
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM workers WHERE variant IS NOT NULL").get()?.n, 0);
  chance.draw = () => 0.99;
  for (let i = 0; i < MIN_JUDGED; i++) assert.equal(routeOf(s, await docs(s, { minutes: 30 })), OPUS);

  assert.deepEqual(settleExperiments(s.db, nowMs()).won, [x.experiment.id]);
  assert.equal(inEffect(s.db, "coder", "docs")?.after, PI);
  assert.equal(routeOf(s, await docs(s, { minutes: 10 })), PI, "the change reaches work");
});

test("experiments: the budget is a target: going past it is news once a week and shows in radar improve, never a broken invariant", () => {
  sim = new Sim({ start: "2026-12-03T09:00:00Z", routes: { "*": [OPUS, SONNET] } });
  const s = sim;
  s.db
    .prepare(
      "INSERT INTO experiments (id, role, task_type, incumbent, challenger, status, started_at) VALUES ('exp-1', 'coder', 'docs', ?, ?, 'running', ?)",
    )
    .run(OPUS, SONNET, nowMs());
  recorded(s, { ticket: docsTicket(s), route: OPUS, tokens: 100_000 });
  for (let i = 0; i < 3; i++) recorded(s, { ticket: docsTicket(s), route: SONNET, tokens: 100_000, experiment: "exp-1" });

  assert.deepEqual(
    checkInvariants(s.db, 0).filter((v) => v.invariant.startsWith("improve")),
    [],
  );
  assert.deepEqual(settleExperiments(s.db, nowMs()).over, ["claude/subscription"]);
  assert.deepEqual(settleExperiments(s.db, nowMs() + 3_600_000).over, [], "once a week, not every pass");
  const news = leadEvents(s.db, 0).items.map((i) => i.text);
  assert.ok(news.some((t) => /Experiments went past the exploration budget on claude\/subscription: 75% .* against 10%/.test(t)));

  const printed: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((x: string) => {
    printed.push(x);
    return true;
  }) as typeof process.stdout.write;
  try {
    runIn(improve, { db: s.db, home: s.w.home, cfg: s.c.cfg, log: s.c.log, actor: ME } as Ctx, parse([]));
  } finally {
    process.stdout.write = write;
  }
  assert.match(printed.join(""), /claude\/subscription: experiments used 75% of its tokens over the last week .*over the 10% target/);
});
