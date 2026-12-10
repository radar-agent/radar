// Experiments on real work (docs/plans/evals.md, "Experiments on real work"): for a role and a type of work, a
// challenger configuration (one the person already lists for the role, and switched on) runs some of the tickets
// instead of the one tried first, chosen at random, inside the exploration budget. Real work stays safe: a challenger's
// work goes through the same review and checks, and a ticket it ran is never given to a challenger again.
//
// Which tickets a challenger gets: a coin flip, then Thompson sampling on each arm's hand-back rate, so a challenger
// that's clearly worse stops getting work and one that's close gets more until the difference is settled. An
// experiment ends when both arms have enough judged runs: won when the challenger isn't worse by more than the error
// bars and is better on tokens, cost or time by a fifth; lost when it's clearly worse or no better after three times
// that; stopped after 30 days without enough runs. A win becomes an improvement (applied or proposed, as the role's
// level allows), and the watch reverts an applied one whose runs afterwards fall short of the test.

import { type Db, event, tx } from "../data/db.ts";
import * as cursors from "../data/tables/cursors.ts";
import { layerOff } from "../harness/catalog.ts";
import { accountOf, parseRoute, type RouteAdvice, type RouteQuestion, routeText } from "../harness/routes.ts";
import { instant, localZone, nowMs } from "../lib/time.ts";
import { budget, ImproveError, isPinned, levelFor } from "./controls.ts";
import { challengerStarts } from "./data/events.ts";
import * as experiments from "./data/experiments.ts";
import { type ScoredRun, scoredRuns } from "./data/runs.ts";
import { adviseApplied, listImprovements, recordImprovement, revertImprovement } from "./improve.ts";
import { failed, HANDED_BACK, median, roleOf, taskType } from "./scorecard.ts";

export type Experiment = experiments.ExperimentRow;

const DAY = 86_400_000;
/** Judged runs (handed back or failed) each arm needs before an experiment is decided. */
export const MIN_JUDGED = 6;
/** How much better a challenger must be on tokens, cost or time to win: a fifth. */
export const BETTER = 0.8;
/** How long an experiment may wait for enough runs, and how long a decided challenger isn't tried again. */
export const EXPERIMENT_DAYS = 30;
/** The window the exploration budget is measured over. */
const BUDGET_WINDOW = 7 * DAY;
/** A ticket the person labels so always runs on the configuration tried first. */
export const NO_EXPERIMENT = "no-experiment";

/** One arm's numbers: its runs, how many were handed back and failed, and the median tokens and minutes and mean
 *  list-price cost per run. */
export type ArmStats = { route: string; runs: number; back: number; failed: number; tokens: number; costUsd: number; minutes: number };

const norm = (route: string) => {
  try {
    return routeText(parseRoute(route));
  } catch {
    return route;
  }
};
const judged = (a: ArmStats) => a.back + a.failed;
const rate = (a: ArmStats) => (judged(a) ? a.back / judged(a) : 0);

function arm(runs: ScoredRun[], route: string): ArmStats {
  const rs = runs.filter((r) => norm(r.route) === route);
  return {
    route,
    runs: rs.length,
    back: rs.filter((r) => HANDED_BACK.has(r.outcome ?? "")).length,
    failed: rs.filter(failed).length,
    tokens: median(rs.map((r) => r.tokens)),
    costUsd: rs.length ? rs.reduce((n, r) => n + r.cost_usd, 0) / rs.length : 0,
    minutes: median(rs.map((r) => (r.ended_at - r.started_at) / 60_000)),
  };
}

/** The runs of a role's type of work since `since`. */
const workOf = (db: Db, role: string, type: string, since: number) =>
  scoredRuns(db, since).filter((r) => roleOf(r) === role && taskType(r) === type);

/** Both arms' numbers since the experiment started. */
export function standings(db: Db, e: Experiment): { incumbent: ArmStats; challenger: ArmStats } {
  const runs = workOf(db, e.role, e.task_type, e.started_at);
  return { incumbent: arm(runs, e.incumbent), challenger: arm(runs, e.challenger) };
}

/** The standard error of the difference between two hand-back rates, smoothed so a perfect arm still has one. */
function seDiff(a: ArmStats, b: ArmStats): number {
  const p = (x: ArmStats) => (x.back + 1) / (judged(x) + 2);
  return Math.sqrt((p(a) * (1 - p(a))) / Math.max(1, judged(a)) + (p(b) * (1 - p(b))) / Math.max(1, judged(b)));
}

/** What the challenger gained, as ratios to the incumbent's (only those by at least a fifth). */
function gains(i: ArmStats, c: ArmStats): string[] {
  const out: string[] = [];
  const x = (n: number) => `${n >= 10 ? Math.round(n) : n.toFixed(1)}×`;
  if (i.tokens > 0 && c.tokens <= BETTER * i.tokens) out.push(`${x(i.tokens / Math.max(1, c.tokens))} fewer tokens`);
  if (i.costUsd > 0 && c.costUsd <= BETTER * i.costUsd) out.push(`${x(i.costUsd / Math.max(0.001, c.costUsd))} cheaper at list price`);
  if (i.minutes > 0 && c.minutes <= BETTER * i.minutes) out.push(`${x(i.minutes / Math.max(0.1, c.minutes))} faster`);
  return out;
}

export type Verdict = { status: "running" | "won" | "lost"; why: string };

/** Whether an experiment is decided, from both arms' numbers. */
export function verdict(i: ArmStats, c: ArmStats): Verdict {
  if (judged(c) < MIN_JUDGED || judged(i) < MIN_JUDGED) return { status: "running", why: "not enough runs yet" };
  const se = seDiff(i, c);
  const handed = `handed back ${c.back}/${judged(c)} vs ${i.back}/${judged(i)}`;
  if (rate(c) < rate(i) - 2 * se) return { status: "lost", why: `worse: ${handed}` };
  const g = gains(i, c);
  if (rate(c) >= rate(i) - se && g.length) return { status: "won", why: `${handed}, ${g.join(", ")}` };
  if (judged(c) >= 3 * MIN_JUDGED) return { status: "lost", why: `no better: ${handed}, and no fifth saved on tokens, cost or time` };
  return { status: "running", why: "not decided yet" };
}

/** The report a win carries to the person: the numbers against what it replaces. */
export function report(e: Experiment, i: ArmStats, c: ArmStats): string {
  const g = gains(i, c);
  return `An A/B test on ${e.role}'s ${e.task_type} work (${judged(c) + judged(i)} judged runs): ${c.route} handed back ${c.back}/${judged(c)} vs ${i.back}/${judged(i)} on ${i.route}${g.length ? `, ${g.join(", ")}` : ""}.`;
}

// --------------------------------------------------------------------------------------------------- choosing work

/** The challenger runs Radar started since `since`: each tagged start matched to the run it became. */
function challengerRuns(db: Db, since: number): ScoredRun[] {
  const starts = challengerStarts(db, since);
  if (!starts.length) return [];
  const runs = scoredRuns(db, since - DAY);
  return starts
    .map((s) => runs.find((r) => r.ticket === s.ticket && norm(r.route) === norm(s.route) && r.started_at >= s.at - 60_000))
    .filter((r): r is ScoredRun => Boolean(r));
}

/** Whether another run on `route` fits the exploration budget: challengers' tokens on its connection over the last
 *  week under the share of all tokens there, and, on a metered connection, their list-price cost this month under the
 *  monthly cap. */
export function withinBudget(db: Db, route: string, now = nowMs()): boolean {
  const b = budget(db);
  if (b.share <= 0) return false;
  const account = accountOf(parseRoute(route));
  const onAccount = (r: ScoredRun) => accountOf(parseRoute(r.route)) === account;
  const since = now - BUDGET_WINDOW;
  const total = scoredRuns(db, since)
    .filter(onAccount)
    .reduce((n, r) => n + r.tokens, 0);
  const mine = challengerRuns(db, since).filter(onAccount);
  if (mine.reduce((n, r) => n + r.tokens, 0) > b.share * total) return false;
  if (b.monthlyUsd !== null && !account.endsWith("/subscription")) {
    const month = instant(now).toZonedDateTimeISO(localZone(now)).with({ day: 1 }).startOfDay().epochMilliseconds;
    const spent = challengerRuns(db, month)
      .filter((r) => !accountOf(parseRoute(r.route)).endsWith("/subscription"))
      .reduce((n, r) => n + r.cost_usd, 0);
    if (spent >= b.monthlyUsd) return false;
  }
  return true;
}

/** Connections where challengers' tokens over the last week passed the budget by more than their largest single run
 *  (the one run allowed to cross it): what the invariant improve-within-budget reports, at the last such run's start. */
export function overBudget(db: Db, now = nowMs()): { account: string; share: number; budget: number; at: number; seq: number }[] {
  const b = budget(db);
  const since = now - BUDGET_WINDOW;
  const mine = challengerRuns(db, since);
  if (!mine.length) return [];
  const all = scoredRuns(db, since);
  const out: { account: string; share: number; budget: number; at: number; seq: number }[] = [];
  for (const account of new Set(mine.map((r) => accountOf(parseRoute(r.route))))) {
    const on = (r: ScoredRun) => accountOf(parseRoute(r.route)) === account;
    const total = all.filter(on).reduce((n, r) => n + r.tokens, 0);
    const runs = mine.filter(on);
    const used = runs.reduce((n, r) => n + r.tokens, 0);
    const biggest = Math.max(...runs.map((r) => r.tokens));
    if (total > 0 && used - biggest > b.share * total) {
      const last = runs.at(-1) as ScoredRun;
      out.push({ account, share: used / total, budget: b.share, at: last.started_at, seq: 0 });
    }
  }
  return out;
}

/** A draw from Beta(a, b) for whole a and b: the a-th smallest of a + b - 1 uniform draws. */
function beta(a: number, b: number, rng: () => number): number {
  const xs = Array.from({ length: a + b - 1 }, rng).sort((x, y) => x - y);
  return xs[a - 1] as number;
}

/** The running experiment for a role's type of work, starting one when the role lists a switched-on configuration
 *  that hasn't been tried against this one lately and the one tried first has a baseline. */
function experimentFor(db: Db, q: RouteQuestion, type: string, incumbent: string): Experiment | null {
  const running = experiments.find(db, { role: q.role, task_type: type, status: "running" });
  if (running?.incumbent === incumbent) return running;
  const now = nowMs();
  if (running) {
    experiments.patch(db, running.id, { status: "stopped", ended_at: now, why: `${q.role}'s first configuration is now ${incumbent}` });
    event(db, "conductor", "experiment_ended", null, { id: running.id, status: "stopped", why: "the first configuration changed" });
  }
  const recent = new Set(
    experiments
      .list(db, { role: q.role, task_type: type })
      .filter((e) => (e.ended_at ?? now) >= now - EXPERIMENT_DAYS * DAY)
      .map((e) => e.challenger),
  );
  // A test needs a baseline: the configuration tried first has MIN_JUDGED judged runs of this work lately.
  const base = arm(workOf(db, q.role, type, now - EXPERIMENT_DAYS * DAY), incumbent);
  if (judged(base) < MIN_JUDGED) return null;
  const candidate = q.routes.find((r) => {
    const t = routeText(r);
    return t !== incumbent && !recent.has(t) && layerOff(q.cfg, r) === null;
  });
  if (!candidate) return null;
  const id = experiments.newId(db);
  const challenger = routeText(candidate);
  experiments.insert(db, { id, role: q.role, task_type: type, incumbent, challenger, status: "running", started_at: now });
  event(db, "conductor", "experiment_started", null, { id, role: q.role, type, incumbent, challenger });
  return experiments.get(db, id) as Experiment;
}

/** The evals route advisor: a challenger for some tickets, while an experiment runs; else an applied change first;
 *  else nothing. Nothing for a pinned role, one that's off, or a ticket labelled no-experiment (applied changes still
 *  reach that ticket). */
/** Where the advisor's random draws come from: a test replaces `draw`. */
export const chance = { draw: Math.random };

export function adviseRoutes(db: Db, q: RouteQuestion, rng: () => number = () => chance.draw()): RouteAdvice | null {
  if (isPinned(db, q.role) || levelFor(db, q.role) === 0) return null;
  const applied = adviseApplied(db, q);
  if (q.ticket.labels.includes(NO_EXPERIMENT)) return applied;
  const type = taskType(q.ticket);
  const incumbent = applied ? routeText(applied.routes[0] as (typeof applied.routes)[number]) : q.routes[0] ? routeText(q.routes[0]) : null;
  if (!incumbent) return applied;
  const e = tx(db, () => experimentFor(db, q, type, incumbent));
  if (!e) return applied;
  if (challengerStarts(db, e.started_at).some((s) => s.ticket === q.ticket.id)) return applied;
  if (rng() >= 0.5) return applied;
  const s = standings(db, e);
  if (
    judged(s.challenger) >= 3 &&
    beta(s.challenger.back + 1, s.challenger.failed + 1, rng) < beta(s.incumbent.back + 1, s.incumbent.failed + 1, rng)
  )
    return applied;
  if (!withinBudget(db, e.challenger)) return applied;
  const challenger = parseRoute(e.challenger);
  const base = applied?.routes ?? q.routes;
  return {
    routes: [challenger, ...base.filter((r) => routeText(r) !== e.challenger)],
    note: `${e.id}: testing ${e.challenger} against ${e.incumbent} on ${q.role}'s ${type} work`,
    tag: { experiment: e.id, arm: "challenger" },
  };
}

// --------------------------------------------------------------------------------------------- deciding, watching

export type Settled = { won: string[]; lost: string[]; stopped: string[]; reverted: string[] };

/** Decides each running experiment that has enough runs, turns a win into an improvement, and reverts an applied one
 *  whose runs since fell short of its test. */
export function settleExperiments(db: Db, now = nowMs(), actor = "conductor"): Settled {
  const out: Settled = { won: [], lost: [], stopped: [], reverted: [] };
  for (const e of experiments.list(db, { status: "running" })) {
    const s = standings(db, e);
    const v = verdict(s.incumbent, s.challenger);
    const end = (status: "won" | "lost" | "stopped", why: string) => {
      experiments.patch(db, e.id, { status, ended_at: now, why, result: JSON.stringify(s) });
      event(db, actor, "experiment_ended", null, { id: e.id, status, why, role: e.role, type: e.task_type });
      out[status === "won" ? "won" : status === "lost" ? "lost" : "stopped"].push(e.id);
    };
    if (v.status === "won") {
      try {
        tx(db, () => {
          recordImprovement(db, actor, {
            role: e.role,
            taskType: e.task_type,
            before: e.incumbent,
            after: e.challenger,
            report: report(e, s.incumbent, s.challenger),
            experiment: e.id,
          });
          end("won", v.why);
        });
      } catch (err) {
        if (!(err instanceof ImproveError)) throw err;
        end("stopped", `won (${v.why}), but ${err.message}`);
      }
    } else if (v.status === "lost") end("lost", v.why);
    else if (now - e.started_at > EXPERIMENT_DAYS * DAY) end("stopped", `too few runs in ${EXPERIMENT_DAYS} days`);
  }
  out.reverted = watchApplied(db, actor);
  return out;
}

/** The watch: an improvement from an experiment, once its runs since applying are judged MIN_JUDGED times, must hand
 *  back about as well as the challenger did in the test; clearly worse (by twice the error bars, on its first
 *  3 × MIN_JUDGED judged runs) and Radar reverts it, saying why. */
function watchApplied(db: Db, actor: string): string[] {
  const out: string[] = [];
  for (const i of listImprovements(db, 200).filter((x) => x.status === "applied" && x.experiment)) {
    const e = experiments.get(db, i.experiment as string);
    if (!e?.result) continue;
    const tested = (JSON.parse(e.result) as { challenger: ArmStats }).challenger;
    const runs = workOf(db, i.role, i.task_type, i.at).filter((r) => norm(r.route) === i.after);
    const judgedRuns = runs.filter((r) => HANDED_BACK.has(r.outcome ?? "") || failed(r)).slice(0, 3 * MIN_JUDGED);
    const since = arm(judgedRuns, i.after);
    if (judged(since) < MIN_JUDGED) continue;
    if (rate(since) < rate(tested) - 2 * seDiff(since, tested)) {
      revertImprovement(
        db,
        actor,
        i.id,
        `since applying, ${i.after} handed back ${since.back}/${judged(since)} on ${i.role}'s ${i.task_type} work, against ${tested.back}/${judged(tested)} in its test`,
      );
      out.push(i.id);
    }
  }
  return out;
}

const JOB = "evals";
/** The conductor's hourly pass: settle experiments and watch applied changes. */
export function evalsJob(db: Db, now = nowMs()): Settled | null {
  const last = cursors.get(db, JOB)?.seq ?? null;
  if (last !== null && now - last < 3_600_000) return null;
  cursors.set(db, JOB, now);
  return settleExperiments(db, now);
}

/** Running experiments, oldest first, each with both arms' numbers so far. */
export const runningExperiments = (db: Db) =>
  experiments.list(db, { status: "running" }, { order: [["started_at", "asc"]] }).map((e) => ({ experiment: e, ...standings(db, e) }));
export const getExperiment = (db: Db, id: string) => experiments.get(db, id);
