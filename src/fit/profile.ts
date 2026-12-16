// A task's profile (docs/plans/matching.md, "Scoring a task"): its kind, the facets its difficulty comes from, and its
// size from an expert's time. Scored when the work is filed, and again when it changes (a plan landing, a rescore);
// every scoring is kept.
//
// The scorer, rubric-1: difficulty = alpha_kind + 80 x (sum of the facets' demands) / (5 x the number of facets),
// rounded and held to 1..100. A facet's demand is its score, 0 to 5, or 5 minus it for an inverse facet
// (checkability); a facet not given counts as its usual. With the five facets every weight is 3.2 and alpha is 10, so
// the easiest work of a kind is 10 and the hardest 90, the ends of its anchors. Size = 10 x log2(expert minutes), held
// to 1..100: 15 minutes is 39, an hour 59, 4 hours 79, 16 hours 99.

import { type Db, event, tx } from "../data/db.ts";
import { nowMs } from "../lib/time.ts";
import { type DifficultyFacet, difficultyFacets, type WorkKind, workKinds } from "../tasks/rubric.ts";
import { getTicket } from "../tasks/tickets.ts";
import * as profiles from "./data/fit-profiles.ts";

/** The scorer's version: a profile keeps the one that scored it, and the reference set reports drift between them. */
export const SCORER = "rubric-1";

export class FitError extends Error {
  override name = "FitError";
}

const clamp = (n: number) => Math.max(1, Math.min(100, Math.round(n)));

/** The difficulty of work of `kind` with these facets (the ones not given count as their usual), 1..100. */
export function difficultyOf(
  kind: Pick<WorkKind, "alpha">,
  facets: Record<string, number>,
  defs: DifficultyFacet[] = difficultyFacets(),
): number {
  if (!defs.length) return clamp(kind.alpha ?? 10);
  const demand = defs.reduce((sum, f) => {
    const v = facets[f.id] ?? f.usual;
    return sum + (f.inverse ? 5 - v : v);
  }, 0);
  return clamp((kind.alpha ?? 10) + (80 * demand) / (5 * defs.length));
}

/** The size score of `minutes` of an expert's time, 1..100. */
export const sizeOf = (minutes: number): number => clamp(10 * Math.log2(Math.max(1, minutes)));

/** Expert time as written (`45m`, `2h`, `1h30m`, `90` for minutes), in minutes. */
export function parseMinutes(s: string): number {
  const t = s.trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const m = /^(?:(\d+(?:\.\d+)?)h)?\s*(?:(\d+(?:\.\d+)?)m(?:in)?)?$/.exec(t);
  if (!m || (!m[1] && !m[2])) throw new FitError(`--size takes an expert's time: 45m, 2h, 1h30m (got ${s})`);
  const minutes = Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
  if (minutes <= 0) throw new FitError("--size must be more than no time");
  return minutes;
}

/** Facets as written (`coupling=3,openness=1`), checked against the facets there are. */
export function parseFacets(s: string): Record<string, number> {
  const defs = difficultyFacets();
  const known = new Set(defs.map((f) => f.id));
  const out: Record<string, number> = {};
  for (const part of s
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    const [k, v] = part.split("=");
    if (!k || v === undefined || !/^\d$/.test(v.trim()) || Number(v) > 5)
      throw new FitError(`--facets takes facet=0..5 pairs, comma-separated (got ${part}); facets: ${[...known].join(", ")}`);
    if (!known.has(k.trim())) throw new FitError(`no facet ${k} (facets: ${[...known].join(", ")})`);
    out[k.trim()] = Number(v);
  }
  return out;
}

export const kindOf = (id: string): WorkKind | undefined => workKinds().find((k) => k.id === id);

/** What a scoring gives: any of the kind, facets and size. Facets merge with the profile's; the rest replace it. */
export type Scoring = { kind?: string; facets?: Record<string, number>; minutes?: number | null };

/** Checks a scoring before anything is written: a known kind, and a kind at all for a ticket not yet profiled. */
export function checkScoring(db: Db, ticket: string | null, s: Scoring): void {
  if (s.kind !== undefined && !kindOf(s.kind))
    throw new FitError(
      `no kind of work ${s.kind} (kinds: ${workKinds()
        .map((k) => k.id)
        .join(", ")})`,
    );
  if (s.kind === undefined && !(ticket && profiles.latest(db, ticket)))
    throw new FitError("say what kind of work it is first: --kind (radar fit kinds lists them)");
}

/** Scores `ticket` (a new profile, merged with its last), and records it. Returns the new profile. */
export function score(
  db: Db,
  actor: string,
  ticket: string,
  s: Scoring,
  o: { source?: string; why?: string | null } = {},
): profiles.ProfileRow {
  if (!getTicket(db, ticket)) throw new FitError(`no ticket ${ticket}`);
  checkScoring(db, ticket, s);
  return tx(db, () => {
    const last = profiles.latest(db, ticket);
    const kindId = s.kind ?? (last?.kind as string);
    const kind = kindOf(kindId) ?? { id: kindId, doc: "", anchors: [] };
    const facets = { ...(last?.facets ?? {}), ...(s.facets ?? {}) };
    const minutes = s.minutes !== undefined ? s.minutes : (last?.minutes ?? null);
    const row = {
      ticket,
      kind: kindId,
      facets,
      minutes,
      size: minutes === null ? null : sizeOf(minutes),
      difficulty: difficultyOf(kind, facets),
      scorer: SCORER,
      source: o.source ?? (last ? "rescored" : "filed"),
      by: actor,
      why: o.why ?? null,
      at: nowMs(),
    };
    const id = profiles.insert(db, row);
    event(db, actor, "ticket_profiled", ticket, {
      kind: row.kind,
      difficulty: row.difficulty,
      ...(row.size !== null ? { size: row.size } : {}),
      facets,
      scorer: SCORER,
      source: row.source,
      ...(last ? { was: { difficulty: last.difficulty, size: last.size } } : {}),
    });
    return { ...row, id };
  });
}

/** A minutes figure in words: `45m`, `2h`, `1h30m`. */
export function minutesText(m: number): string {
  if (m < 60) return `${Math.round(m)}m`;
  const h = Math.floor(m / 60);
  const rest = Math.round(m - h * 60);
  return rest ? `${h}h${rest}m` : `${h}h`;
}

/** A profile in a line: `code · difficulty 42 · size 59 (1h)`. */
export const profileLine = (p: Pick<profiles.ProfileRow, "kind" | "difficulty" | "size" | "minutes">): string =>
  `${p.kind} · difficulty ${p.difficulty}${p.size !== null ? ` · size ${p.size}${p.minutes !== null ? ` (${minutesText(p.minutes)})` : ""}` : ""}`;

/** A plan's spec rescores the ticket it planned: nothing left to decide (openness 0), and a test that proves it when it
 *  names one (checkability 4). Only a ticket with a profile; once per plan. */
export function rescoreFromPlan(db: Db, plan: { plan: string; ticket: string; handoff: string }): boolean {
  if (!profiles.latest(db, plan.ticket) || profiles.scoredFrom(db, plan.ticket, `plan:${plan.plan}`)) return false;
  const facets: Record<string, number> = { openness: 0 };
  if (/^\s*\**test:?\**:?\s*\S/im.test(plan.handoff)) facets.checkability = 4;
  const known = new Set(difficultyFacets().map((f) => f.id));
  score(
    db,
    "radar",
    plan.ticket,
    { facets: Object.fromEntries(Object.entries(facets).filter(([k]) => known.has(k))) },
    {
      source: `plan:${plan.plan}`,
      why: `${plan.plan}'s spec decided what was open`,
    },
  );
  return true;
}

/** What a ticket's work is for measuring it: its profile's kind and 20-point difficulty band (`code 41–60`), or null
 *  with no profile. What the fit module gives a point that asks a ticket's kind (the evals scorecard's). */
export function kindForTicket(db: Db, ticket: string): string | null {
  const p = profiles.latest(db, ticket);
  if (!p) return null;
  const lo = Math.min(80, Math.floor((p.difficulty - 1) / 20) * 20);
  return `${p.kind} ${lo + 1}–${lo + 20}`;
}
