// Abilities (docs/plans/matching.md, step 2): public priors and model facts read from their sources once a day, and
// every configuration's ability per kind and horizon fit from graded outcomes once a day (src/fit/learn.ts), each fit
// kept so a ceiling that moved is news. Advisory: nothing here changes which configuration a run starts on.
//
// Priors join configurations by canonical model id. A harness's alias (`opus`) is the newest model of its family as
// the facts sources list it (ALIASES); any other model id is its canonical form. A model no source names gets no
// prior: it's dropped, never guessed. A prior is discounted by half for each of vendor-reported, scaffold-bound and
// saturated, and by half again once its result is older than six months; all of a model's priors together are worth
// at most MAX_WEIGHT runs. The map from a source's numbers to Radar's scale is calibrated on Radar's own runs: a shift,
// the runs-weighted mean gap between fitted abilities and their priors over configurations with CALIBRATE_RUNS or more
// runs, once two models have them. Until then priors count half: wide, and the abilities say so.

import { type Db, event, tx } from "../data/db.ts";
import { ABILITY_PRIORS, canonicalModel, type Fetch, MODEL_FACTS } from "../harness/priors.ts";
import { accountOf, isScriptRoute, parseRoute, routeText } from "../harness/routes.ts";
import type { Config as Settings } from "../lib/config.ts";
import { nowMs } from "../lib/time.ts";
import { workKinds } from "../tasks/rubric.ts";
import type { AbilityRow, PriorUsed } from "./data/fit-abilities.ts";
import * as abilityRows from "./data/fit-abilities.ts";
import * as factsTable from "./data/fit-facts.ts";
import * as fits from "./data/fit-fits.ts";
import * as outcomes from "./data/fit-outcomes.ts";
import type { PriorRow } from "./data/fit-priors.ts";
import * as priorsTable from "./data/fit-priors.ts";
import * as profiles from "./data/fit-profiles.ts";
import * as sources from "./data/fit-sources.ts";
import { routeChoices } from "./data/work.ts";
import { best, type Logged, type Policy, snips } from "./ips.ts";
import { CEILING_GAP, type Config, type Gauss, learn, type Obs, sdOfWeight } from "./learn.ts";
import { fitLogOf } from "./log.ts";
import { LABEL } from "./outcome.ts";

const DAY = 86_400_000;
/** A harness's model aliases and the family each names the newest model of. */
export const ALIASES: Record<string, string> = {
  opus: "claude-opus",
  sonnet: "claude-sonnet",
  haiku: "claude-haiku",
  fable: "claude-fable",
};
/** What all of a model's priors together are worth, in runs. */
export const MAX_WEIGHT = 5;
/** How old a result may be before it counts half. */
export const STALE_MS = 183 * DAY;
/** Runs a configuration needs at a kind before it calibrates the priors. */
export const CALIBRATE_RUNS = 10;
/** A ceiling that moves this far between fits is news, for a configuration with runs of its own at the kind (one with
 *  none moves only with its priors). */
export const NEWS_MOVE = 10;
/** How long fits are kept (the newest two always are). */
const KEEP_MS = 90 * DAY;

/** A model the facts sources list, with what they say of it. */
type Known = Pick<factsTable.FactsRow, "model" | "facts">;

/** The model `model` (as a configuration names it) is, by canonical id: an alias's family's newest in the facts, else
 *  its canonical form. */
export function resolveModel(model: string, facts: Known[]): string {
  const family = ALIASES[model.trim().toLowerCase()];
  if (family) {
    const newest = facts
      .filter((f) => f.facts.family === family && typeof f.facts.released === "string")
      .sort((a, b) => String(b.facts.released).localeCompare(String(a.facts.released)) || a.model.localeCompare(b.model))[0];
    if (newest) return newest.model;
  }
  return canonicalModel(model);
}

/** A configuration as the fit sees it, or null for one that names no model (a script, a harness's own default). */
export function configOf(text: string, facts: Known[]): Config | null {
  try {
    const r = parseRoute(text);
    if (isScriptRoute(r) || !r.model) return null;
    return { route: routeText(r), harness: r.harness, account: accountOf(r), model: resolveModel(r.model, facts), effort: r.effort ?? "" };
  } catch {
    return null;
  }
}

/** What a prior is worth in runs now, after its discounts. */
export function weightOf(p: Pick<PriorRow, "weight" | "flags" | "measured_at">, now: number): number {
  const flags = p.flags.filter((f) => f === "vendor" || f === "scaffold" || f === "saturated").length;
  return p.weight * 0.5 ** flags * (now - p.measured_at > STALE_MS ? 0.5 : 1);
}

/** The priors that apply, as one: their weighted mean, their weight (at most MAX_WEIGHT) and the sources they're from;
 *  null when none does. */
export function combine(rows: PriorRow[], now: number): PriorUsed | null {
  let w = 0;
  let s = 0;
  const from = new Set<string>();
  for (const r of rows) {
    const x = weightOf(r, now);
    if (!(x > 0)) continue;
    w += x;
    s += x * r.mean;
    from.add(r.source);
  }
  if (!(w > 0)) return null;
  return { mean: Math.round((s / w) * 10) / 10, weight: Math.round(Math.min(w, MAX_WEIGHT) * 100) / 100, sources: [...from].sort() };
}

/** The graded outcomes the fit learns from: each ticket with a profile whose first run named a model, its pass so far
 *  (a part still pending counts as held, as the grade does). */
export function observations(db: Db, facts: factsTable.FactsRow[]): Obs[] {
  const rows = outcomes.since(db, LABEL, 0);
  const prof = profiles.latestOf(
    db,
    rows.map((r) => r.ticket),
  );
  return rows.flatMap((o) => {
    const p = prof.get(o.ticket);
    const c = o.route ? configOf(o.route, facts) : null;
    return p && c ? [{ ...c, kind: p.kind, difficulty: p.difficulty, size: p.size, pass: o.pass ? 1 : 0 } satisfies Obs] : [];
  });
}

export type Fitted = { fit: fits.FitRow; abilities: AbilityRow[]; moves: Move[] };
export type Move = { route: string; kind: string; from: number; to: number; runs: number };

/** Fits every configuration's abilities now and keeps the fit: the configurations that ran, and those in any role's
 *  list. Records `fit_ceiling_moved` when a ceiling of a configuration with runs moved NEWS_MOVE points or more since
 *  the last fit. */
export function refit(db: Db, settings: Pick<Settings, "routes">, o: { now?: number; actor?: string } = {}): Fitted {
  const now = o.now ?? nowMs();
  const t0 = performance.now();
  const facts = factsTable.all(db);
  const obs = observations(db, facts);
  const configs = Object.values(settings.routes ?? {})
    .flat()
    .flatMap((r) => configOf(r, facts) ?? []);
  const kinds = workKinds().map((k) => k.id);
  const byModel = new Map<string, PriorRow[]>();
  for (const p of priorsTable.all(db)) byModel.set(p.model, [...(byModel.get(p.model) ?? []), p]);
  const priorOf = (model: string, kind: string) =>
    combine(
      (byModel.get(model) ?? []).filter((p) => p.axis === "ability" && (p.kind === kind || p.kind === "*")),
      now,
    );
  const horizonOf = (model: string) =>
    combine(
      (byModel.get(model) ?? []).filter((p) => p.axis === "horizon"),
      now,
    );
  const asGauss = (p: PriorUsed | null, shift: number | null): Gauss | null =>
    p ? { mean: p.mean + (shift ?? 0), sd: sdOfWeight(p.weight * (shift === null ? 0.5 : 1)) } : null;

  // Calibration: fit without ability priors, then compare where Radar has enough runs of its own.
  let shift: number | null = null;
  if (obs.length && byModel.size) {
    const bare = learn({ outcomes: obs, horizon: (m) => asGauss(horizonOf(m), 0) });
    const model = new Map(obs.map((x) => [x.route, x.model]));
    let w = 0;
    let s = 0;
    const models = new Set<string>();
    for (const a of bare.abilities) {
      const m = model.get(a.route);
      const p = m ? priorOf(m, a.kind) : null;
      if (!m || !p || a.runs < CALIBRATE_RUNS) continue;
      w += a.runs;
      s += a.runs * (a.ability - p.mean);
      models.add(m);
    }
    if (models.size >= 2) shift = Math.round((s / w) * 10) / 10;
  }
  const learned = learn({
    outcomes: obs,
    configs,
    kinds,
    ability: (m, k) => asGauss(priorOf(m, k), shift),
    horizon: (m) => asGauss(horizonOf(m), 0),
  });
  const modelOf = new Map([...obs, ...configs].map((c) => [c.route, c.model]));
  const previous = fits.latest(db)[0];
  const before = previous ? new Map(abilityRows.ofFit(db, previous.id).map((r) => [`${r.route}\u0000${r.kind}`, r])) : new Map();
  const ms = Math.round(performance.now() - t0);
  return tx(db, () => {
    const id = fits.insert(db, { at: now, label: LABEL, outcomes: obs.length, shift, ms });
    const rows: AbilityRow[] = learned.abilities.map((a) => {
      const model = modelOf.get(a.route) ?? "";
      const p = priorOf(model, a.kind);
      return {
        fit: id,
        route: a.route,
        kind: a.kind,
        ability: a.ability,
        sd: a.sd,
        horizon: a.horizon,
        horizon_sd: a.horizonSd,
        runs: a.runs,
        model_runs: a.modelRuns,
        model,
        prior: p ? { ...p, mean: Math.round((p.mean + (shift ?? 0)) * 10) / 10, weight: shift === null ? p.weight / 2 : p.weight } : null,
      };
    });
    for (const r of rows) abilityRows.insert(db, r);
    const moves: Move[] = rows.flatMap((r) => {
      const b = before.get(`${r.route}\u0000${r.kind}`);
      if (!b || !r.runs || Math.abs(r.ability - b.ability) < NEWS_MOVE) return [];
      return [{ route: r.route, kind: r.kind, from: ceilingOf(b), to: ceilingOf(r), runs: r.runs }];
    });
    if (moves.length) event(db, o.actor ?? "conductor", "fit_ceiling_moved", null, { fit: id, moves });
    fits.prune(db, now - KEEP_MS, 2);
    const fit = fits.latest(db)[0] as fits.FitRow;
    return { fit, abilities: rows, moves };
  });
}

export const ceilingOf = (r: Pick<AbilityRow, "ability">) => Math.round((r.ability - CEILING_GAP) * 10) / 10;
/** The 20th percentile of a row's ceiling and of its horizon: what choosing will lean on. */
export const ceiling20 = (r: Pick<AbilityRow, "ability" | "sd">) => Math.round((r.ability - CEILING_GAP - 0.8416 * r.sd) * 10) / 10;
export const horizon20 = (r: Pick<AbilityRow, "horizon" | "horizon_sd">) => Math.round((r.horizon - 0.8416 * r.horizon_sd) * 10) / 10;

/** The newest fit and what it found, or null before the first. */
export function latestFit(db: Db): { fit: fits.FitRow; abilities: AbilityRow[] } | null {
  const fit = fits.latest(db)[0];
  return fit ? { fit, abilities: abilityRows.ofFit(db, fit.id) } : null;
}

/** Whether the fit is due: none yet, the last a day old, or a source read since it. When how work is graded has changed,
 *  as soon as history is graded the new way, and not on part of it. */
export function fitDue(db: Db, now = nowMs()): boolean {
  const last = fits.latest(db)[0];
  if (!last) return true;
  if (last.label !== LABEL) return !outcomes.ungraded(db, LABEL);
  return now - last.at >= DAY || sources.all(db).some((s) => (s.fetched_at ?? 0) > last.at);
}

/** Whether a source is due a read: one never read, or read a day ago. */
export function sourcesDue(db: Db, now = nowMs()): boolean {
  const ids = [...ABILITY_PRIORS.list(), ...MODEL_FACTS.list()].map((s) => s.id);
  return ids.some((id) => {
    const s = sources.get(db, id);
    return !s || now - s.tried_at >= DAY;
  });
}

export type SourceResult = { id: string; what: "priors" | "facts"; rows: number; error: string | null };

/** Reads every source of priors and facts with `get`, replacing what each gave before; a source that fails keeps its
 *  last rows and records why. */
export async function refreshSources(db: Db, get: Fetch, now = nowMs()): Promise<SourceResult[]> {
  const out: SourceResult[] = [];
  const record = (id: string, what: "priors" | "facts", rows: number, error: string | null, write: () => void) => {
    tx(db, () => {
      if (!error) write();
      const had = sources.get(db, id);
      sources.put(db, {
        id,
        what,
        tried_at: now,
        fetched_at: error ? (had?.fetched_at ?? null) : now,
        rows: error ? (had?.rows ?? 0) : rows,
        error,
      });
    });
    out.push({ id, what, rows, error });
  };
  for (const s of ABILITY_PRIORS.list()) {
    try {
      const got = await s.fetch(get, now);
      const rows: PriorRow[] = got.map((p) => ({
        source: s.id,
        benchmark: p.benchmark,
        model: p.model,
        kind: p.kind,
        axis: p.axis,
        score: p.score,
        mean: p.mean,
        weight: p.weight,
        flags: (["vendor", "scaffold", "saturated"] as const).filter((f) => p[f]),
        measured_at: Math.round(p.measured),
        fetched_at: now,
      }));
      record(s.id, "priors", rows.length, null, () => priorsTable.replace(db, s.id, rows));
    } catch (e) {
      record(s.id, "priors", 0, (e as Error).message, () => {});
    }
  }
  for (const s of MODEL_FACTS.list()) {
    try {
      const got = await s.fetch(get, now);
      const rows = got.map(({ model, ...facts }) => ({ model, source: s.id, facts, fetched_at: now }));
      record(s.id, "facts", rows.length, null, () => factsTable.replace(db, s.id, rows));
    } catch (e) {
      record(s.id, "facts", 0, (e as Error).message, () => {});
    }
  }
  return out;
}

/** The chance the newest fit gives `route` of passing work of this kind, difficulty and size; null when it has none. */
export function chanceOf(rows: AbilityRow[]): (route: string, d: Pick<Logged, "kind" | "difficulty" | "size">) => number | null {
  const by = new Map(rows.map((r) => [`${r.route}\u0000${r.kind}`, r]));
  const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
  return (route, d) => {
    const r = d.kind && d.difficulty !== null ? by.get(`${route}\u0000${d.kind}`) : undefined;
    if (!r || d.difficulty === null) return null;
    const size = d.size === null ? 1 : sigmoid((r.horizon + CEILING_GAP - d.size) / 10);
    return sigmoid((r.ability - d.difficulty) / 10) * size;
  };
}

/** The logged routing decisions since `since` with how their work went: each ticket's first decision (the run its
 *  outcome's configuration comes from), the candidates that could run, and its profile. */
export function loggedDecisions(db: Db, since: number): Logged[] {
  const first = new Map<string, ReturnType<typeof routeChoices>[number]>();
  for (const c of routeChoices(db, since)) if (!first.has(c.ticket)) first.set(c.ticket, c);
  const graded = new Map(outcomes.since(db, LABEL, 0).map((o) => [o.ticket, o]));
  const prof = profiles.latestOf(db, [...first.keys()]);
  return [...first.values()].flatMap((c) => {
    const o = graded.get(c.ticket);
    if (!o) return [];
    const p = prof.get(c.ticket);
    const log = fitLogOf(c.choice);
    return [
      {
        ...(log ? { fit: Object.fromEntries(log.candidates.filter((x) => x.share > 0).map((x) => [x.route, x.share])) } : {}),
        ticket: c.ticket,
        route: c.choice.route,
        p: c.choice.p,
        candidates: c.choice.candidates.filter((x) => !x.skipped).map((x) => x.route),
        kind: p?.kind ?? null,
        difficulty: p?.difficulty ?? null,
        size: p?.size ?? null,
        pass: o.pass ? 1 : 0,
      },
    ];
  });
}

/** The policy that picks, among what could run, the configuration the newest fit rates likeliest to pass. */
export const byFit = (rows: AbilityRow[]): Policy => best(chanceOf(rows));
export { snips };
