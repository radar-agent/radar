// Which arm of an experiment a run counts for, and what experiments spent. One rule, read by assignment (a ticket the
// challenger ran never gets it again), the exploration budget and the results: a run counts for the arm whose
// configuration, version or role it really ran as, as its `workers` row records, never for the arm an advisor meant it
// for. A run the advisor gave the challenger that started on something else (its connection held, its layer switched
// off) tested nothing, and counts as neither the challenger's evidence nor its spend.
import type { Db } from "../data/db.ts";
import { accountOf, parseRoute, type Route, routeText } from "../harness/routes.ts";
import { instant, localZone, nowMs } from "../lib/time.ts";
import { budget } from "./controls.ts";
import { challengerStarts, roleAdvisedStarts } from "./data/events.ts";
import * as experiments from "./data/experiments.ts";
import { type ScoredRun, scoredRuns } from "./data/runs.ts";
import { roleOf } from "./scorecard.ts";
import { inScope, readStage } from "./stages.ts";

const DAY = 86_400_000;
/** The window the exploration budget is measured over. */
export const BUDGET_WINDOW = 7 * DAY;

export type Arm = "challenger" | "incumbent";
/** What decides a run's arm: an experiment's kind and two sides (an applied improvement read the same way: `before`
 *  as the incumbent, `after` as the challenger). */
export type Sides = Pick<experiments.ExperimentRow, "id" | "kind" | "incumbent" | "challenger" | "change">;
/** What a run's arm is read from: its `workers` row. */
export type ArmRun = Pick<ScoredRun, "route" | "variant" | "role" | "repo" | "stage" | "workflow">;

/** A list of configurations, written `a, b` (or space-separated): an arm of a configuration experiment, best first. */
export const routeList = (text: string): Route[] =>
  text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((r) => parseRoute(r));
export const routesText = (routes: Route[]) => routes.map(routeText).join(", ");

/** A configuration as Radar writes it, or the text as given when it isn't one. */
export const normRoute = (route: string) => {
  try {
    return routeText(parseRoute(route));
  } catch {
    return route;
  }
};

/** The arm a run counts for in an experiment, or null for neither. A configuration experiment: the incumbent's
 *  configuration, or one of the challenger's, as the role is written. A role experiment: the version it started as, or
 *  the role as written. A stage experiment: the role it ran its stage as, in the experiment's scope. */
export function armOf(e: Sides, r: ArmRun): Arm | null {
  if (e.kind === "role") return r.variant === e.id ? "challenger" : r.variant ? null : "incumbent";
  if (e.kind === "stage") {
    const c = readStage(e.change);
    if (!c || !inScope(c, r)) return null;
    const role = roleOf(r);
    return role === e.challenger ? "challenger" : role === e.incumbent ? "incumbent" : null;
  }
  if (r.variant) return null;
  const route = normRoute(r.route);
  if (route === normRoute(e.incumbent)) return "incumbent";
  return routeList(e.challenger).some((c) => routeText(c) === route) ? "challenger" : null;
}

/** Whether this ticket already ran as an experiment's challenger. */
export const ranChallenger = (db: Db, e: Sides & { started_at: number }, ticket: string) =>
  scoredRuns(db, e.started_at).some((r) => r.ticket === ticket && armOf(e, r) === "challenger");

/** Exploration since `since`: the runs an advisor started as an experiment's challenger (a configuration, a version
 *  or a role) that really ran as it, each once. */
export function explorationRuns(db: Db, since: number): ScoredRun[] {
  const starts = [...challengerStarts(db, since), ...roleAdvisedStarts(db, null, since)];
  if (!starts.length) return [];
  const runs = scoredRuns(db, since - DAY);
  const known = new Map<string, experiments.ExperimentRow | undefined>();
  const out = new Map<string, ScoredRun>();
  for (const s of starts) {
    if (!known.has(s.experiment)) known.set(s.experiment, experiments.get(db, s.experiment));
    const e = known.get(s.experiment);
    const run = runs.find((r) => r.ticket === s.ticket && r.started_at >= s.at - 60_000);
    if (e && run && armOf(e, run) === "challenger") out.set(`${run.ticket}#${run.epoch}`, run);
  }
  return [...out.values()].sort((a, b) => a.started_at - b.started_at);
}

/** What experiments used on one connection over the budget's window: their tokens, everything's, their share, the
 *  budget, and the largest single run (the one run allowed to cross the budget). */
export type Use = { account: string; tokens: number; total: number; share: number; budget: number; biggest: number };

/** Exploration per connection over the last week, for each connection experiments ran on. */
export function explorationUse(db: Db, now = nowMs()): Use[] {
  const since = now - BUDGET_WINDOW;
  const mine = explorationRuns(db, since);
  if (!mine.length) return [];
  const all = scoredRuns(db, since);
  const b = budget(db);
  const acct = (r: ScoredRun) => accountOf(parseRoute(r.route));
  return [...new Set(mine.map(acct))].map((account) => {
    const runs = mine.filter((r) => acct(r) === account);
    const tokens = runs.reduce((n, r) => n + r.tokens, 0);
    const total = all.filter((r) => acct(r) === account).reduce((n, r) => n + r.tokens, 0);
    return { account, tokens, total, share: total ? tokens / total : 0, budget: b.share, biggest: Math.max(...runs.map((r) => r.tokens)) };
  });
}

/** Connections where experiments went past the budget by more than their largest single run. The budget is a target:
 *  the advisors stop giving challengers work on a connection once it's reached, and an overrun is reported, not held
 *  against anyone. */
export const overruns = (db: Db, now = nowMs()) =>
  explorationUse(db, now).filter((u) => u.total > 0 && u.tokens - u.biggest > u.budget * u.total);

/** What experiments cost this month on metered connections, at list price. */
export function monthSpend(db: Db, now = nowMs()): number {
  const month = instant(now).toZonedDateTimeISO(localZone(now)).with({ day: 1 }).startOfDay().epochMilliseconds;
  return explorationRuns(db, month)
    .filter((r) => !accountOf(parseRoute(r.route)).endsWith("/subscription"))
    .reduce((n, r) => n + r.cost_usd, 0);
}

/** Whether another run on `route` fits the exploration budget: experiments' tokens on its connection over the last
 *  week under the share of all tokens there, and, on a metered connection, their list-price cost this month under the
 *  monthly cap. */
export function withinBudget(db: Db, route: string, now = nowMs()): boolean {
  const b = budget(db);
  if (b.share <= 0) return false;
  const account = accountOf(parseRoute(route));
  const u = explorationUse(db, now).find((x) => x.account === account);
  if (u && u.tokens > b.share * u.total) return false;
  return b.monthlyUsd === null || account.endsWith("/subscription") || monthSpend(db, now) < b.monthlyUsd;
}

/** Whether another stage experiment's run fits the budget. Its configuration isn't chosen yet when its role is, so
 *  it's measured on everything: experiments' tokens over the last week under the share of every run's. */
export function stageWithinBudget(db: Db, now = nowMs()): boolean {
  const b = budget(db);
  if (b.share <= 0) return false;
  const since = now - BUDGET_WINDOW;
  const total = scoredRuns(db, since).reduce((n, r) => n + r.tokens, 0);
  return explorationRuns(db, since).reduce((n, r) => n + r.tokens, 0) <= b.share * total;
}
