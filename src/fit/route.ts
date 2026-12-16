// Choosing a configuration by fit (docs/plans/matching.md, step 3, "Choosing"): the fit module's route advisor. Among
// the configurations a run's role may use and that can start now, for a ticket with a profile:
//
//   1. needs: drop one its kind's work can't use at all (a model whose facts say it calls no tools); unknown keeps it;
//   2. the floor: keep one only if its chance of success at its cautious end (p20 of ability and horizon) reaches the
//      person's floor for the work's stakes (the ticket's risk) and check (its checkability facet);
//   3. expected cost: cost(c) + (1 − fit) × failure cost, with a Thompson draw from each one's ability for the fit, and
//      every one that cleared keeping at least MIN_SHARE of the choice, so another way of choosing can be judged later.
//
// Cost is a selection penalty, never part of what's learned. In `shadow` (the default) the list is left as it was and
// the choice is only logged on the run's routing decision; `on` puts the pick first and drops what didn't clear. When
// nothing clears, work isn't blocked: the likeliest runs, marked no-fit, which is news for the lead.

import type { Db } from "../data/db.ts";
import { ESCALATED } from "../harness/pick.ts";
import { parseRoute, type Route, type RouteAdvice, type RouteQuestion, routeText } from "../harness/routes.ts";
import { nowMs } from "../lib/time.ts";
import { riskOf } from "../tasks/risk.ts";
import { difficultyFacets, type WorkNeeds, workKinds } from "../tasks/rubric.ts";
import { getTicket } from "../tasks/tickets.ts";
import { ceiling20, horizon20, resolveModel } from "./abilities.ts";
import type { AbilityRow } from "./data/fit-abilities.ts";
import * as abilityRows from "./data/fit-abilities.ts";
import * as factsTable from "./data/fit-facts.ts";
import * as fits from "./data/fit-fits.ts";
import * as profiles from "./data/fit-profiles.ts";
import * as tree from "./data/fit-tree.ts";
import { eventsOf, failureCosts, type RunCost, runCosts } from "./data/work.ts";
import { CEILING_GAP } from "./learn.ts";
import type { FitLog, Judged } from "./log.ts";
import { LABEL } from "./outcome.ts";
import { type Check, floors, routingMode, STRONG_CHECK, type Stakes } from "./settings.ts";

/** The least share of the choice every configuration that cleared the floor keeps. */
export const MIN_SHARE = 0.05;
/** A miss costs this many runs of the dearest candidate, until failed work of the kind has a recorded cost. */
export const FAILURE_MULTIPLE = 3;
/** Runs a configuration needs in the usage log before its own mean cost is used. */
export const MIN_COST_RUNS = 3;
/** Failed tickets of a kind needed before what they cost is its failure cost. */
export const MIN_FAILURES = 5;
/** How far back costs are read, and how long what's read is kept before it's read again. */
const COST_WINDOW = 90 * 86_400_000;
const COST_TTL = 10 * 60_000;
const DRAWS = 400;
const Z20 = 0.8416;

/** Where the chooser's random draws come from: a test replaces `draw`. */
export const chance = { draw: Math.random };

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The chance a configuration of this ability and horizon (its 80% point, as `fit_abilities` keeps it) does work of
 *  this difficulty and size (none: size isn't a factor). */
export const fitOf = (ability: number, horizon: number, difficulty: number, size: number | null): number =>
  sigmoid((ability - difficulty) / 10) * (size === null ? 1 : sigmoid((horizon + CEILING_GAP - size) / 10));

/** A configuration as the chooser weighs it: its ability and horizon with their sds, and a run's cost. */
export type Candidate = { route: string; ability: number; sd: number; horizon: number; horizonSd: number; cost: number };
export type Choice = { candidates: Judged[]; pick: string; runnerUp: string | null; p: number; noFit: boolean };

function normal(rng: () => number): number {
  let u = 0;
  while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** Chooses among `cands` (at least one) for work of this difficulty and size: those whose p20 fit reaches `floor`, by
 *  expected cost with fit drawn from each one's posterior, each that cleared keeping `minShare`; `p` is the pick's
 *  share, estimated from `draws` draws. With none cleared, the likeliest (`noFit`). */
export function choose(
  cands: Candidate[],
  work: { difficulty: number; size: number | null },
  o: { floor: number; failureCost: number; minShare?: number; draws?: number; rng?: () => number },
): Choice {
  const rng = o.rng ?? (() => chance.draw());
  const judged: Judged[] = cands.map((c) => {
    const fit = fitOf(c.ability, c.horizon, work.difficulty, work.size);
    const p20 = fitOf(c.ability - Z20 * c.sd, c.horizon - Z20 * c.horizonSd, work.difficulty, work.size);
    return { route: c.route, fit, p20, cleared: p20 >= o.floor, cost: c.cost, expected: c.cost + (1 - fit) * o.failureCost, share: 0 };
  });
  const cleared = judged.filter((j) => j.cleared);
  if (!cleared.length) {
    const [best, next] = [...judged].sort((a, b) => b.fit - a.fit);
    if (!best) throw new Error("nothing to choose among");
    best.share = 1;
    return { candidates: judged, pick: best.route, runnerUp: next?.route ?? null, p: 1, noFit: true };
  }
  const byRoute = new Map(cands.map((c) => [c.route, c]));
  const wins = new Map(cleared.map((j) => [j.route, 0]));
  const draws = o.draws ?? DRAWS;
  for (let i = 0; i < draws; i++) {
    let top = cleared[0]?.route as string;
    let topE = Number.POSITIVE_INFINITY;
    for (const j of cleared) {
      const c = byRoute.get(j.route) as Candidate;
      const f = fitOf(c.ability + c.sd * normal(rng), c.horizon + c.horizonSd * normal(rng), work.difficulty, work.size);
      const e = c.cost + (1 - f) * o.failureCost;
      if (e < topE) {
        top = j.route;
        topE = e;
      }
    }
    wins.set(top, (wins.get(top) ?? 0) + 1);
  }
  const m = o.minShare ?? MIN_SHARE;
  const k = cleared.length;
  for (const j of cleared) j.share = m * k >= 1 ? 1 / k : (1 - m * k) * ((wins.get(j.route) ?? 0) / draws) + m;
  let u = rng();
  let pick = cleared.at(-1) as Judged;
  for (const j of cleared) {
    u -= j.share;
    if (u < 0) {
      pick = j;
      break;
    }
  }
  const runnerUp = cleared.filter((j) => j !== pick).sort((a, b) => a.expected - b.expected)[0]?.route ?? null;
  return { candidates: judged, pick: pick.route, runnerUp, p: pick.share, noFit: false };
}

/** What the chooser reads besides the fit: runs' costs, what failed work cost by kind, and model facts. */
type Ledger = { runs: RunCost[]; failures: Map<string, { n: number; usd: number }>; facts: factsTable.FactsRow[] };
const ledgers = new WeakMap<Db, { at: number; ledger: Ledger }>();
function ledgerOf(db: Db): Ledger {
  const now = nowMs();
  const had = ledgers.get(db);
  if (had && now - had.at < COST_TTL && now >= had.at) return had.ledger;
  const ledger: Ledger = {
    runs: runCosts(db, now - COST_WINDOW),
    failures: new Map(failureCosts(db, LABEL, now - COST_WINDOW).map((f) => [f.kind, { n: f.n, usd: f.usd }])),
    facts: factsTable.all(db),
  };
  ledgers.set(db, { at: now, ledger });
  return ledger;
}
/** Forgets what was read, so the next choice reads the ledger again (after a test writes usage). */
export const forgetLedger = (db: Db) => void ledgers.delete(db);

/** A model's facts, every source's merged. */
const factsOf = (l: Ledger, model: string): Record<string, unknown> =>
  Object.assign({}, ...l.facts.filter((f) => f.model === model).map((f) => f.facts));

/** A run's cost on `route`: its own mean from the usage log once it has MIN_COST_RUNS runs; else tokens per run on its
 *  harness (cache reads at a tenth) at its model's price; else unknown. */
export function runCost(l: Ledger, route: Route): { usd: number; from: "runs" | "price" } | null {
  const config = routeText({ ...route, effort: null });
  const own = l.runs.filter((r) => r.config === config && (!route.effort || r.effort === route.effort));
  const n = own.reduce((s, r) => s + r.n, 0);
  if (n >= MIN_COST_RUNS) return { usd: own.reduce((s, r) => s + r.n * r.usd, 0) / n, from: "runs" };
  const price = route.model
    ? (factsOf(l, resolveModel(route.model, l.facts)).price as { input?: number; output?: number } | undefined)
    : undefined;
  if (typeof price?.input !== "number" || typeof price.output !== "number") return null;
  const same = l.runs.filter((r) => r.harness === route.harness);
  const pool = same.reduce((s, r) => s + r.n, 0) >= MIN_COST_RUNS ? same : l.runs;
  const total = pool.reduce((s, r) => s + r.n, 0);
  if (!total) return null;
  const mean = (k: "input" | "cached" | "output") => pool.reduce((s, r) => s + r.n * r[k], 0) / total;
  return { usd: ((mean("input") + mean("cached") / 10) * price.input + mean("output") * price.output) / 1e6, from: "price" };
}

/** Why a configuration can't take work with these needs, by its model's facts, or null (a fact not known keeps it). */
export function needsMiss(needs: WorkNeeds | undefined, facts: Record<string, unknown>): string | null {
  if (!needs) return null;
  if (needs.tools && facts.tools === false) return "its model calls no tools";
  const input = Array.isArray(facts.input) ? (facts.input as string[]) : null;
  const missing = input ? (needs.input ?? []).filter((m) => !input.includes(m)) : [];
  if (missing.length) return `its model takes no ${missing.join(" or ")} input`;
  if (needs.context && typeof facts.context === "number" && facts.context < needs.context)
    return `its model's context is ${facts.context} tokens, under ${needs.context}`;
  return null;
}

const abilityCache = new WeakMap<Db, { id: number; rows: AbilityRow[] }>();
/** The newest fit's findings, read once per fit. */
function newestAbilities(db: Db): AbilityRow[] | null {
  const f = fits.latest(db)[0];
  if (!f) return null;
  const had = abilityCache.get(db);
  if (had?.id === f.id) return had.rows;
  const rows = abilityRows.ofFit(db, f.id);
  abilityCache.set(db, { id: f.id, rows });
  return rows;
}

/** The fit module's route advisor (ROUTE_ADVISORS). No opinion when routing is off, the ticket has no profile, there's
 *  no fit yet, or none of the configurations that can start has an ability at the ticket's kind. */
export function adviseFit(q: RouteQuestion): RouteAdvice | null {
  const mode = routingMode(q.db);
  if (mode === "off") return null;
  const all = newestAbilities(q.db);
  if (!all) return null;
  const node = tree.get(q.db, q.ticket.id);
  if (mode === "on" && (node?.part === "plan" || node?.part === "split")) return strongestFirst(q, node, all);
  const prof = profiles.latest(q.db, q.ticket.id);
  if (!prof) return null;
  const rows = new Map(all.filter((r) => r.kind === prof.kind).map((r) => [r.route, r]));
  if (!rows.size) return null;
  const runnable = (r: Route) => !q.blocked?.(r);
  const ledger = ledgerOf(q.db);

  // The candidates: each configuration that can start, and the efforts the fit knows of one that leaves effort open.
  const pool = new Map<string, Route>();
  for (const r of q.routes) {
    if (!runnable(r)) continue;
    const base = routeText(r);
    const open = !r.effort && r.connection && r.model;
    const variants = open ? [...rows.keys()].filter((k) => k.startsWith(`${base}@`)).map(parseRoute) : [];
    for (const v of [r, ...variants]) if (!pool.has(routeText(v)) && runnable(v)) pool.set(routeText(v), v);
  }
  const needs = workKinds().find((k) => k.id === prof.kind)?.needs;
  const missed: { route: string; why: string }[] = [];
  const unjudged: Route[] = [];
  const judged: { route: Route; row: AbilityRow }[] = [];
  for (const [text, r] of pool) {
    const row = rows.get(text);
    if (!row) {
      unjudged.push(r);
      continue;
    }
    const why = needsMiss(needs, factsOf(ledger, row.model));
    if (why) missed.push({ route: text, why });
    else judged.push({ route: r, row });
  }
  if (!judged.length) return null;
  // A ticket that moved up after failing on a configuration is judged on stronger ones only; with none, nothing
  // clears it.
  const from = q.ticket.labels.includes(ESCALATED)
    ? (eventsOf(q.db, q.ticket.id, ["escalated"]).at(-1)?.p.from as string | undefined)
    : undefined;
  const fromRow = from ? rows.get(from) : undefined;
  const stronger = fromRow ? judged.filter((j) => j.row.ability > fromRow.ability) : judged;
  const beyond = Boolean(fromRow) && !stronger.length;
  if (fromRow && stronger.length) judged.splice(0, judged.length, ...stronger);

  const ticket = getTicket(q.db, q.ticket.id);
  const stakes: Stakes = ticket ? riskOf(q.db, ticket).risk : "standard";
  const usual = difficultyFacets().find((f) => f.id === "checkability")?.usual ?? STRONG_CHECK;
  const check: Check = (prof.facets.checkability ?? usual) >= STRONG_CHECK ? "strong" : "weak";
  const floor = floors(q.db)[stakes][check];
  const costs = judged.map((j) => runCost(ledger, j.route));
  const known = costs.flatMap((c) => (c ? [c.usd] : [])).sort((a, b) => a - b);
  const guess = known.length ? (known[Math.floor((known.length - 1) / 2)] as number) : 0;
  const recorded = ledger.failures.get(prof.kind);
  const dearest = Math.max(0, ...costs.map((c) => c?.usd ?? guess));
  const failureCost = recorded && recorded.n >= MIN_FAILURES ? recorded.usd : FAILURE_MULTIPLE * dearest || 1;
  const choice = choose(
    judged.map((j, i) => ({
      route: routeText(j.route),
      ability: j.row.ability,
      sd: j.row.sd,
      horizon: j.row.horizon,
      horizonSd: j.row.horizon_sd,
      cost: costs[i]?.usd ?? guess,
    })),
    { difficulty: prof.difficulty, size: prof.size },
    { floor: beyond ? Number.POSITIVE_INFINITY : floor, failureCost },
  );
  const listedFirst = q.routes.find(runnable);
  const log: FitLog = {
    mode,
    kind: prof.kind,
    difficulty: prof.difficulty,
    size: prof.size,
    stakes,
    check,
    floor,
    failureCost: r3(failureCost),
    failureFrom: recorded && recorded.n >= MIN_FAILURES ? "recorded" : "default",
    candidates: choice.candidates.map((c, i) => ({
      route: c.route,
      fit: r3(c.fit),
      p20: r3(c.p20),
      cleared: c.cleared,
      cost: r3(c.cost),
      costFrom: costs[i]?.from ?? "unknown",
      expected: r3(c.expected),
      share: r3(c.share),
      ceiling: ceiling20(judged[i]?.row as AbilityRow),
      horizon: horizon20(judged[i]?.row as AbilityRow),
    })),
    ...(missed.length ? { needs: missed } : {}),
    ...(unjudged.length ? { unjudged: unjudged.map(routeText) } : {}),
    pick: choice.pick,
    runnerUp: choice.runnerUp,
    p: r3(choice.p),
    noFit: choice.noFit,
    ...(fromRow ? { escalatedFrom: from } : {}),
    listed: listedFirst ? routeText(listedFirst) : null,
  };
  const estimates = Object.fromEntries(choice.candidates.map((c) => [c.route, r3(c.fit)]));
  const why = choice.noFit
    ? `nothing clears the ${floor} floor for ${prof.kind} at difficulty ${prof.difficulty}: ${choice.pick} is likeliest`
    : `${choice.pick} for ${prof.kind} at difficulty ${prof.difficulty} (floor ${floor}, chance ${r3(choice.p)})`;
  if (mode === "shadow") return { routes: q.routes, note: `shadow: fit would run ${why}`, estimates, log };

  const routeOf = new Map(judged.map((j) => [routeText(j.route), j.route]));
  const head = choice.noFit
    ? [...choice.candidates].sort((a, b) => b.fit - a.fit)
    : [
        ...choice.candidates.filter((c) => c.route === choice.pick),
        ...choice.candidates.filter((c) => c.cleared && c.route !== choice.pick).sort((a, b) => a.expected - b.expected),
      ];
  const routes = [...head.map((c) => routeOf.get(c.route) as Route), ...unjudged, ...q.routes.filter((r) => !runnable(r))];
  const seen = new Set<string>();
  return {
    routes: routes.filter((r) => !seen.has(routeText(r)) && Boolean(seen.add(routeText(r)))),
    note: `fit: ${why}`,
    p: choice.noFit ? 1 : r3(choice.p),
    estimates,
    log,
  };
}

/** Work fit filed to plan or split a ticket nothing cleared: the strongest configurations first, by ability at
 *  planning where one of them has planning runs, else at the kind of the work it plans, with no draw. */
function strongestFirst(q: RouteQuestion, node: tree.NodeRow, all: AbilityRow[]): RouteAdvice | null {
  const runnable = (r: Route) => !q.blocked?.(r);
  const rootKind = profiles.latest(q.db, node.parent ?? node.root)?.kind;
  const at = (kind: string | undefined) => all.filter((r) => r.kind === kind && q.routes.some((x) => routeText(x) === r.route));
  const planned = at("planning");
  const ability = new Map((planned.some((r) => r.runs > 0) ? planned : at(rootKind)).map((r) => [r.route, r.ability]));
  const known = q.routes.filter((r) => runnable(r) && ability.has(routeText(r)));
  if (!known.length) return null;
  const ranked = [...known].sort((a, b) => (ability.get(routeText(b)) ?? 0) - (ability.get(routeText(a)) ?? 0));
  const rest = q.routes.filter((r) => !ranked.includes(r));
  return {
    routes: [...ranked, ...rest],
    note: `fit: the strongest first for ${node.part === "split" ? "splitting" : "planning"} ${node.parent ?? node.root}, which nothing cleared`,
    estimates: {},
  };
}
