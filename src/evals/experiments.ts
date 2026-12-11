// Experiments on real work (docs/plans/evals.md, "Experiments on real work"): for a role and a type of work, a
// challenger runs some of the tickets instead of what runs now, chosen at random, inside the exploration budget. The
// challenger is another configuration (kind route: one the person already lists for the role, and switched on), or a
// version of the role itself (kind role: one change to its prompt, description, skills, tools or budget, proposed with
// `radar improve try` and run on all of the role's work; versions.ts). Real work stays safe: a challenger's
// work goes through the same review and checks, and a ticket it ran is never given to a challenger again.
//
// Which tickets a challenger gets: a coin flip, then Thompson sampling on each arm's hand-back rate, so a challenger
// that's clearly worse stops getting work and one that's close gets more until the difference is settled. An
// experiment ends when both arms have enough judged runs. Each arm is measured on hand-backs, PR rounds, review
// findings, step-backs and escalations (quality) and on tokens, cost and time (spend), and the comparison records
// what got better and what got worse. Won when no quality measure is worse and one is better, or spend is better and
// none worse; lost when it hands back clearly less, or is no better after three times the runs; stopped after 30 days
// without enough runs. A win becomes an improvement (applied or proposed, as the role's
// level allows), and the watch reverts an applied one whose runs afterwards fall short of the test.

import { type Db, event, tx } from "../data/db.ts";
import * as cursors from "../data/tables/cursors.ts";
import { layerOff } from "../harness/catalog.ts";
import { accountOf, parseRoute, type RouteAdvice, type RouteQuestion, routeText } from "../harness/routes.ts";
import { isPerson } from "../lib/actor.ts";
import type { Home } from "../lib/home.ts";
import { instant, localZone, nowMs } from "../lib/time.ts";
import { type RolePatch, undoOf } from "../roles/edit.ts";
import { budget, ImproveError, isPinned, levelFor } from "./controls.ts";
import { challengerStarts } from "./data/events.ts";
import * as experiments from "./data/experiments.ts";
import { reviewIssues, type ScoredRun, scoredRuns, ticketEventCounts } from "./data/runs.ts";
import { ANY_TYPE, adviseApplied, listImprovements, recordImprovement, revertImprovement } from "./improve.ts";
import { failed, HANDED_BACK, median, roleOf, taskType } from "./scorecard.ts";
import { ranChallenger, readStage, stageRuns, stageWithinBudget, where } from "./stages.ts";
import { AS_WRITTEN, mayWiden, readChange, summarize, writeVersion } from "./versions.ts";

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

/** One arm's numbers: its runs, how many were handed back and failed, the median tokens and minutes and mean
 *  list-price cost per run, and per ticket it ran, the mean PR rounds, review findings, step-backs and escalations.
 *  `route` names the arm: a configuration, or for a role experiment "as written" or the version's id. */
export type ArmStats = {
  route: string;
  runs: number;
  back: number;
  failed: number;
  tokens: number;
  costUsd: number;
  minutes: number;
  tickets?: number;
  rounds?: number;
  findings?: number;
  stepBacks?: number;
  escalations?: number;
};

const norm = (route: string) => {
  try {
    return routeText(parseRoute(route));
  } catch {
    return route;
  }
};
const judged = (a: ArmStats) => a.back + a.failed;
const rate = (a: ArmStats) => (judged(a) ? a.back / judged(a) : 0);

/** Runs on a configuration, as the role is written. */
const onRoute = (runs: ScoredRun[], route: string) => runs.filter((r) => !r.variant && norm(r.route) === route);

/** One arm's numbers from its runs; with `db`, its tickets' PR rounds, findings, step-backs and escalations too. */
function arm(runs: ScoredRun[], label: string, db?: Db): ArmStats {
  const tickets = [...new Set(runs.map((r) => r.ticket))];
  const a: ArmStats = {
    route: label,
    runs: runs.length,
    back: runs.filter((r) => HANDED_BACK.has(r.outcome ?? "")).length,
    failed: runs.filter(failed).length,
    tokens: median(runs.map((r) => r.tokens)),
    costUsd: runs.length ? runs.reduce((n, r) => n + r.cost_usd, 0) / runs.length : 0,
    minutes: median(runs.map((r) => (r.ended_at - r.started_at) / 60_000)),
    tickets: tickets.length,
  };
  if (!db || !tickets.length) return a;
  const signs = ticketEventCounts(db, tickets, ["pr_round", "review_stepback", "escalated"]);
  const issues = reviewIssues(db, tickets);
  const mean = (f: (t: string) => number) => tickets.reduce((n, t) => n + f(t), 0) / tickets.length;
  return {
    ...a,
    rounds: mean((t) => signs.get(t)?.pr_round ?? 0),
    findings: mean((t) => issues.get(t) ?? 0),
    stepBacks: mean((t) => signs.get(t)?.review_stepback ?? 0),
    escalations: mean((t) => signs.get(t)?.escalated ?? 0),
  };
}

/** The runs of a role's type of work (every type: ANY_TYPE) since `since`. */
const workOf = (db: Db, role: string, type: string, since: number) =>
  scoredRuns(db, since).filter((r) => roleOf(r) === role && (type === ANY_TYPE || taskType(r) === type));

/** Both arms' numbers since the experiment started. A role experiment's incumbent is every run as the role is written;
 *  its challenger, the runs started as its version. */
export function standings(db: Db, e: Experiment): { incumbent: ArmStats; challenger: ArmStats } {
  const sc = e.kind === "stage" ? readStage(e.change) : null;
  if (sc) {
    const runs = stageRuns(db, sc, e.started_at);
    return {
      incumbent: arm(
        runs.filter((r) => roleOf(r) === e.incumbent),
        e.incumbent,
        db,
      ),
      challenger: arm(
        runs.filter((r) => roleOf(r) === e.challenger),
        e.challenger,
        db,
      ),
    };
  }
  const runs = workOf(db, e.role, e.task_type, e.started_at);
  if (e.kind === "role")
    return {
      incumbent: arm(
        runs.filter((r) => !r.variant),
        AS_WRITTEN,
        db,
      ),
      challenger: arm(
        runs.filter((r) => r.variant === e.id),
        e.id,
        db,
      ),
    };
  return { incumbent: arm(onRoute(runs, e.incumbent), e.incumbent, db), challenger: arm(onRoute(runs, e.challenger), e.challenger, db) };
}

/** The standard error of the difference between two hand-back rates, smoothed so a perfect arm still has one. */
function seDiff(a: ArmStats, b: ArmStats): number {
  const p = (x: ArmStats) => (x.back + 1) / (judged(x) + 2);
  return Math.sqrt((p(a) * (1 - p(a))) / Math.max(1, judged(a)) + (p(b) * (1 - p(b))) / Math.max(1, judged(b)));
}

/** How the challenger compared with the incumbent, measure by measure: what got better and what got worse (spend by a
 *  fifth; a per-ticket measure by a fifth and at least 0.2; hand-backs by more than the error bars), and whether each
 *  was on quality or spend. */
export type Comparison = {
  better: string[];
  worse: string[];
  quality: { better: boolean; worse: boolean };
  spend: { better: boolean; worse: boolean };
};

export function compare(i: ArmStats, c: ArmStats): Comparison {
  const out: Comparison = { better: [], worse: [], quality: { better: false, worse: false }, spend: { better: false, worse: false } };
  const x = (n: number) => `${n >= 10 ? Math.round(n) : n.toFixed(1)}×`;
  const one = (n: number) => n.toFixed(1);
  if (judged(i) && judged(c)) {
    const se = seDiff(i, c);
    const handed = `${c.back}/${judged(c)} vs ${i.back}/${judged(i)}`;
    if (rate(c) > rate(i) + se) {
      out.better.push(`handed back more (${handed})`);
      out.quality.better = true;
    } else if (rate(c) < rate(i) - se) {
      out.worse.push(`handed back less (${handed})`);
      out.quality.worse = true;
    }
  }
  const perTicket: [string, number | undefined, number | undefined][] = [
    ["PR rounds a ticket", i.rounds, c.rounds],
    ["review findings a ticket", i.findings, c.findings],
    ["step-backs a ticket", i.stepBacks, c.stepBacks],
    ["escalations a ticket", i.escalations, c.escalations],
  ];
  for (const [name, a, b] of perTicket) {
    if (a === undefined || b === undefined) continue;
    if (a - b >= 0.2 && b <= BETTER * a) {
      out.better.push(`fewer ${name} (${one(b)} vs ${one(a)})`);
      out.quality.better = true;
    } else if (b - a >= 0.2 && a <= BETTER * b) {
      out.worse.push(`more ${name} (${one(b)} vs ${one(a)})`);
      out.quality.worse = true;
    }
  }
  const spend: [number, number, number, string, string][] = [
    [i.tokens, c.tokens, 1, "fewer tokens", "more tokens"],
    [i.costUsd, c.costUsd, 0.001, "cheaper at list price", "dearer at list price"],
    [i.minutes, c.minutes, 0.1, "faster", "slower"],
  ];
  for (const [a, b, floor, less, more] of spend) {
    if (a > 0 && b <= BETTER * a) {
      out.better.push(`${x(a / Math.max(floor, b))} ${less}`);
      out.spend.better = true;
    } else if (b > 0 && a <= BETTER * b) {
      out.worse.push(`${x(b / Math.max(floor, a))} ${more}`);
      out.spend.worse = true;
    }
  }
  return out;
}

/** The comparison in a line: "better: …; worse: …". */
export const tradeoffs = (m: Comparison) =>
  [m.better.length ? `better: ${m.better.join(", ")}` : "", m.worse.length ? `worse: ${m.worse.join(", ")}` : ""]
    .filter(Boolean)
    .join("; ") || "no measure moved by a fifth";

export type Verdict = { status: "running" | "won" | "lost"; why: string };

/** Whether an experiment is decided, from both arms' numbers. */
export function verdict(i: ArmStats, c: ArmStats): Verdict {
  if (judged(c) < MIN_JUDGED || judged(i) < MIN_JUDGED) return { status: "running", why: "not enough runs yet" };
  const se = seDiff(i, c);
  const handed = `handed back ${c.back}/${judged(c)} vs ${i.back}/${judged(i)}`;
  if (rate(c) < rate(i) - 2 * se) return { status: "lost", why: `worse: ${handed}` };
  const m = compare(i, c);
  const wins = !m.quality.worse && (m.quality.better || (m.spend.better && !m.spend.worse));
  if (rate(c) >= rate(i) - se && wins) return { status: "won", why: `${handed}; ${tradeoffs(m)}` };
  if (judged(c) >= 3 * MIN_JUDGED) return { status: "lost", why: `no better: ${handed}; ${tradeoffs(m)}` };
  return { status: "running", why: "not decided yet" };
}

/** What an experiment tried, in a line: the challenger configuration, or the change its version of the role makes. */
export function tried(e: Experiment): string {
  if (e.kind === "stage")
    return `${e.challenger} against ${e.incumbent} on ${where(readStage(e.change) ?? { stage: e.task_type, workflow: null })}`;
  if (e.kind !== "role") return `${e.challenger} against ${e.incumbent}`;
  return `a version of ${e.role} (${readChange(e.change)?.summary ?? "?"}) against the role as written`;
}

/** The report a win carries to the person: what got better and worse, against what it replaces. */
export function report(e: Experiment, i: ArmStats, c: ArmStats): string {
  const m = compare(i, c);
  const n = judged(c) + judged(i);
  if (e.kind === "stage")
    return `A test on ${where(readStage(e.change) ?? { stage: e.task_type, workflow: null })} (${n} judged runs) of ${e.challenger} instead of ${e.incumbent}${e.hypothesis ? `, tried because ${e.hypothesis}` : ""}: ${e.challenger} handed back ${c.back}/${judged(c)} vs ${i.back}/${judged(i)}; ${tradeoffs(m)}.`;
  if (e.kind === "role")
    return `A test on ${e.role}'s work (${n} judged runs) of ${readChange(e.change)?.summary ?? "a change"}${e.hypothesis ? `, tried because ${e.hypothesis}` : ""}: it handed back ${c.back}/${judged(c)} vs ${i.back}/${judged(i)} as written; ${tradeoffs(m)}.`;
  return `An A/B test on ${e.role}'s ${e.task_type} work (${n} judged runs): ${c.route} handed back ${c.back}/${judged(c)} vs ${i.back}/${judged(i)} on ${i.route}; ${tradeoffs(m)}.`;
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
  const running = experiments.find(db, { role: q.role, task_type: type, status: "running", kind: "route" });
  if (running?.incumbent === incumbent) return running;
  const now = nowMs();
  if (running) {
    experiments.patch(db, running.id, { status: "stopped", ended_at: now, why: `${q.role}'s first configuration is now ${incumbent}` });
    event(db, "conductor", "experiment_ended", null, { id: running.id, status: "stopped", why: "the first configuration changed" });
  }
  const recent = new Set(
    experiments
      .list(db, { role: q.role, task_type: type, kind: "route" })
      .filter((e) => (e.ended_at ?? now) >= now - EXPERIMENT_DAYS * DAY)
      .map((e) => e.challenger),
  );
  // A test needs a baseline: the configuration tried first has MIN_JUDGED judged runs of this work lately.
  const base = arm(onRoute(workOf(db, q.role, type, now - EXPERIMENT_DAYS * DAY), incumbent), incumbent);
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
  // A version of the role on trial takes the role's work: no configuration test starts beside it.
  const trial = roleTrial(db, q.role);
  if (trial) return adviseTrial(db, q, trial, applied, rng);
  const incumbent = applied ? routeText(applied.routes[0] as (typeof applied.routes)[number]) : q.routes[0] ? routeText(q.routes[0]) : null;
  if (!incumbent) return applied;
  const e = tx(db, () => experimentFor(db, q, type, incumbent));
  if (!e) return applied;
  if (!challengerTakes(db, e, q.ticket.id, e.challenger, rng)) return applied;
  const challenger = parseRoute(e.challenger);
  const base = applied?.routes ?? q.routes;
  return {
    routes: [challenger, ...base.filter((r) => routeText(r) !== e.challenger)],
    note: `${e.id}: testing ${e.challenger} against ${e.incumbent} on ${q.role}'s ${type} work`,
    tag: { experiment: e.id, arm: "challenger" },
  };
}

/** Whether a challenger should take this ticket: never one it already ran, a coin flip, then Thompson sampling on both
 *  arms' hand-back rates once the challenger has 3 judged runs, then the budget on the configuration it would run. */
function challengerTakes(db: Db, e: Experiment, ticket: string, route: string, rng: () => number): boolean {
  if (challengerStarts(db, e.started_at).some((s) => s.ticket === ticket)) return false;
  if (rng() >= 0.5) return false;
  const s = standings(db, e);
  if (
    judged(s.challenger) >= 3 &&
    beta(s.challenger.back + 1, s.challenger.failed + 1, rng) < beta(s.incumbent.back + 1, s.incumbent.failed + 1, rng)
  )
    return false;
  return withinBudget(db, route);
}

/** Whether a stage experiment's challenger takes this ticket: never one it already ran, a coin flip, then Thompson
 *  sampling on both arms once the challenger has 3 judged runs, then the exploration budget. */
export function stageTakes(db: Db, e: Experiment, ticket: string, rng: () => number = () => chance.draw()): boolean {
  if (ranChallenger(db, e, ticket)) return false;
  if (rng() >= 0.5) return false;
  const s = standings(db, e);
  if (
    judged(s.challenger) >= 3 &&
    beta(s.challenger.back + 1, s.challenger.failed + 1, rng) < beta(s.incumbent.back + 1, s.incumbent.failed + 1, rng)
  )
    return false;
  return stageWithinBudget(db, nowMs() - BUDGET_WINDOW);
}

/** A role experiment's advice: the run starts as the version, on the configurations it would have had. */
function adviseTrial(db: Db, q: RouteQuestion, e: Experiment, applied: RouteAdvice | null, rng: () => number): RouteAdvice | null {
  const routes = applied?.routes ?? q.routes;
  const first = routes[0];
  if (!first || !challengerTakes(db, e, q.ticket.id, routeText(first), rng)) return applied;
  return {
    routes,
    note: `${e.id}: trying ${tried(e)} on some of ${q.role}'s work`,
    tag: { experiment: e.id, arm: "challenger" },
    variant: e.id,
  };
}

/** The role that reads a role's runs and proposes the next change to try (defaults/roles/tuner.md in this module). */
export const TUNER = "tuner";
/** Who may start a trial: the person, the lead, or the tuner. */
export const mayTry = (actor: string) =>
  isPerson(actor) || actor === "agent:lead" || / via lead$/.test(actor) || actor === `agent:${TUNER}`;

/** The version of a role on trial, if one is. */
export const roleTrial = (db: Db, role: string): Experiment | undefined => experiments.find(db, { role, status: "running", kind: "role" });

/** Starts trying a version of a role on its work: one change (`patch`) and what it should improve (`hypothesis`). Any
 *  experiment running on the role stops. Refused while the role is off or pinned, for a change that's no change, and for
 *  one that widens what the role may do unless `actor` may grant that (versions.ts, mayWiden). */
export function tryRole(db: Db, home: Home, actor: string, o: { role: string; patch: RolePatch; hypothesis: string }): Experiment {
  const { role, patch } = o;
  if (!mayTry(actor)) throw new ImproveError("trying a version of a role is the person's, the lead's or the tuner's");
  if (role === TUNER) throw new ImproveError("the tuner isn't tuned by trials: change it with radar role set");
  if (!o.hypothesis.trim()) throw new ImproveError('say what it should improve, and why: --why "…"');
  if (isPinned(db, role)) throw new ImproveError(`${role} is pinned: Radar doesn't change it (radar improve unpin ${role})`);
  if (levelFor(db, role) === 0) throw new ImproveError(`improving ${role} is off (radar improve level propose|apply --role ${role})`);
  const undo = undoOf(home, role, patch);
  const changed = Object.keys(patch).filter(
    (k) => JSON.stringify(patch[k as keyof RolePatch]) !== JSON.stringify(undo[k as keyof RolePatch]),
  );
  if (!changed.length) throw new ImproveError(`that's ${role} as it's written already`);
  const refused = mayWiden(home, actor, role, patch);
  if (refused) throw new ImproveError(`not tried: ${refused}`);
  const now = nowMs();
  const summary = summarize(home, role, patch);
  return tx(db, () => {
    for (const e of experiments.list(db, { role, status: "running" })) {
      const why = `replaced by a trial of ${summary}`;
      experiments.patch(db, e.id, { status: "stopped", ended_at: now, why, result: JSON.stringify(standings(db, e)) });
      event(db, actor, "experiment_ended", null, { id: e.id, status: "stopped", why, role: e.role, type: e.task_type });
    }
    const id = experiments.newId(db);
    writeVersion(home, role, id, patch);
    experiments.insert(db, {
      id,
      role,
      task_type: ANY_TYPE,
      incumbent: AS_WRITTEN,
      challenger: id,
      status: "running",
      started_at: now,
      kind: "role",
      change: JSON.stringify({ summary, patch }),
      hypothesis: o.hypothesis.trim(),
      proposed_by: actor,
    });
    event(db, actor, "experiment_started", null, {
      id,
      role,
      type: ANY_TYPE,
      kind: "role",
      incumbent: AS_WRITTEN,
      challenger: id,
      change: summary,
      why: o.hypothesis.trim(),
    });
    return experiments.get(db, id) as Experiment;
  });
}

/** Stops an experiment: what it measured so far is kept, and nothing changes. */
export function stopExperiment(db: Db, actor: string, id: string, why: string): Experiment {
  const e = experiments.get(db, id);
  if (!e) throw new ImproveError(`no experiment ${id} (radar improve lists them)`);
  if (e.status !== "running") throw new ImproveError(`${id} is ${e.status}, not running`);
  if (!why.trim()) throw new ImproveError('say why: radar improve stop <exp-…> --why "…"');
  experiments.patch(db, id, { status: "stopped", ended_at: nowMs(), why: why.trim(), result: JSON.stringify(standings(db, e)) });
  event(db, actor, "experiment_ended", null, { id, status: "stopped", why: why.trim(), role: e.role, type: e.task_type });
  return experiments.get(db, id) as Experiment;
}

// --------------------------------------------------------------------------------------------- deciding, watching

export type Settled = { won: string[]; lost: string[]; stopped: string[]; reverted: string[] };

/** Decides each running experiment that has enough runs, turns a win into an improvement, and reverts an applied one
 *  whose runs since fell short of its test. */
export function settleExperiments(db: Db, now = nowMs(), actor = "conductor", home?: Home): Settled {
  const out: Settled = { won: [], lost: [], stopped: [], reverted: [] };
  for (const e of experiments.list(db, { status: "running" })) {
    const s = standings(db, e);
    const v = verdict(s.incumbent, s.challenger);
    const end = (status: "won" | "lost" | "stopped", why: string) => {
      experiments.patch(db, e.id, { status, ended_at: now, why, result: JSON.stringify(s) });
      event(db, actor, "experiment_ended", null, { id: e.id, status, why, role: e.role, type: e.task_type });
      out[status === "won" ? "won" : status === "lost" ? "lost" : "stopped"].push(e.id);
    };
    if (v.status === "won" && e.kind === "role" && !home) continue;
    if (v.status === "won") {
      try {
        tx(db, () => {
          recordImprovement(
            db,
            actor,
            {
              role: e.role,
              taskType: e.task_type,
              before: e.incumbent,
              after: e.challenger,
              report: report(e, s.incumbent, s.challenger),
              experiment: e.id,
              ...(e.kind === "role" ? { role_change: readChange(e.change) ?? undefined } : {}),
              ...(e.kind === "stage" ? { stage_change: readStage(e.change) ?? undefined } : {}),
            },
            home,
          );
          end("won", v.why);
        });
      } catch (err) {
        if (!(err instanceof ImproveError)) throw err;
        end("stopped", `won (${v.why}), but ${err.message}`);
      }
    } else if (v.status === "lost") end("lost", v.why);
    else if (now - e.started_at > EXPERIMENT_DAYS * DAY) end("stopped", `too few runs in ${EXPERIMENT_DAYS} days`);
  }
  out.reverted = watchApplied(db, actor, home);
  return out;
}

/** The watch: an improvement from an experiment, once its runs since applying are judged MIN_JUDGED times, must hand
 *  back about as well as the challenger did in the test; clearly worse (by twice the error bars, on its first
 *  3 × MIN_JUDGED judged runs) and Radar reverts it, saying why. */
function watchApplied(db: Db, actor: string, home?: Home): string[] {
  const out: string[] = [];
  for (const i of listImprovements(db, 200).filter((x) => x.status === "applied" && x.experiment)) {
    if (i.kind === "role" && !home) continue;
    const e = experiments.get(db, i.experiment as string);
    if (!e?.result) continue;
    const tested = (JSON.parse(e.result) as { challenger: ArmStats }).challenger;
    const sc = i.kind === "stage" ? readStage(i.change) : null;
    const runs = sc
      ? stageRuns(db, sc, i.at).filter((r) => roleOf(r) === i.after)
      : i.kind === "role"
        ? workOf(db, i.role, i.task_type, i.at).filter((r) => !r.variant)
        : onRoute(workOf(db, i.role, i.task_type, i.at), i.after);
    const judgedRuns = runs.filter((r) => HANDED_BACK.has(r.outcome ?? "") || failed(r)).slice(0, 3 * MIN_JUDGED);
    const since = arm(judgedRuns, i.after);
    if (judged(since) < MIN_JUDGED) continue;
    if (rate(since) < rate(tested) - 2 * seDiff(since, tested)) {
      const what =
        i.kind === "role" ? `${i.role} with ${readChange(i.change)?.summary ?? "the change"}` : sc ? `${i.after} on ${where(sc)}` : i.after;
      try {
        revertImprovement(
          db,
          actor,
          i.id,
          `since applying, ${what} handed back ${since.back}/${judged(since)} on ${i.role}'s ${i.task_type === ANY_TYPE ? "" : `${i.task_type} `}work, against ${tested.back}/${judged(tested)} in its test`,
          home,
        );
        out.push(i.id);
      } catch (err) {
        if (!(err instanceof ImproveError)) throw err;
      }
    }
  }
  return out;
}

const JOB = "evals";
/** The conductor's hourly pass: settle experiments and watch applied changes. */
export function evalsJob(db: Db, now = nowMs(), home?: Home): Settled | null {
  const last = cursors.get(db, JOB)?.seq ?? null;
  if (last !== null && now - last < 3_600_000) return null;
  cursors.set(db, JOB, now);
  return settleExperiments(db, now, "conductor", home);
}

/** Running experiments, oldest first, each with both arms' numbers so far. */
export const runningExperiments = (db: Db) =>
  experiments.list(db, { status: "running" }, { order: [["started_at", "asc"]] }).map((e) => ({ experiment: e, ...standings(db, e) }));
export const getExperiment = (db: Db, id: string) => experiments.get(db, id);
