// A/B tests on real work (src/evals/experiments.ts), driven through the real conductor by the simulator: an experiment
// starts once the configuration tried first has a baseline, a challenger gets some tickets (never one it already ran),
// a win becomes an applied change with its numbers, and the watch reverts it when its runs since fall short.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { pin, setBudget } from "../src/evals/controls.ts";
import { type ArmStats, chance, evalsJob, MIN_JUDGED, runningExperiments, settleExperiments, verdict } from "../src/evals/experiments.ts";
import { inEffect, listImprovements } from "../src/evals/improve.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { loadModules } from "../src/lib/modules.ts";
import { nowMs } from "../src/lib/time.ts";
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
