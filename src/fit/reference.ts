// The reference set (docs/plans/matching.md, "The reference set"): finished, profiled tickets frozen with their brief,
// accepted change and outcome, stratified across kinds and difficulty bands. The difficulty scale is held to it: when
// the scorer changes, `rescore` reports how far the set moved, and a mean shift past DRIFT_SHIFT or a rank correlation
// under DRIFT_RANK is drift to fix before new scores are trusted.

import { type Db, event, tx } from "../data/db.ts";
import { nowMs } from "../lib/time.ts";
import { getTicket } from "../tasks/tickets.ts";
import * as outcomes from "./data/fit-outcomes.ts";
import * as profiles from "./data/fit-profiles.ts";
import * as reference from "./data/fit-reference.ts";
import { eventsOf, finishedProfiled, prOf } from "./data/work.ts";
import { LABEL } from "./outcome.ts";
import { difficultyOf, FitError, kindOf, SCORER } from "./profile.ts";
import { band, spearman } from "./report.ts";

export const DRIFT_SHIFT = 5;
export const DRIFT_RANK = 0.8;

/** The accepted change behind a ticket: its PR, else the commit it landed or was handed back at. */
function diffOf(db: Db, ticket: string, branch: string | null): string | null {
  const pr = prOf(db, ticket);
  if (pr) return pr.url || pr.key;
  const evs = eventsOf(db, ticket, ["landed", "handback"]);
  const last = evs.at(-1);
  const sha = last ? String(last.p.sha ?? last.p.head ?? "") : "";
  return branch ? `${branch}${sha ? `@${sha.slice(0, 12)}` : ""}` : null;
}

/** Freezes the reference set: up to `n` finished, profiled tickets whose outcome is final, taken in turn from each kind
 *  and difficulty band (newest first within one), so every stratum is represented. Refused while a set exists, unless
 *  `replace`. Returns the tickets frozen. */
export function freeze(db: Db, actor: string, o: { n?: number; replace?: boolean } = {}): reference.ReferenceRow[] {
  const n = o.n ?? 80;
  if (n < 1) throw new FitError("--n must be at least 1");
  if (reference.count(db) && !o.replace)
    throw new FitError(`a reference set of ${reference.count(db)} is frozen already: radar fit reference rescore, or freeze --replace`);
  const pool = finishedProfiled(db, LABEL);
  const prof = profiles.latestOf(db, pool);
  const strata = new Map<string, string[]>();
  for (const id of pool) {
    const p = prof.get(id);
    if (!p) continue;
    const key = `${p.kind} ${band(p.difficulty)}`;
    strata.set(key, [...(strata.get(key) ?? []), id]);
  }
  const keys = [...strata.keys()].sort();
  const picked: string[] = [];
  while (picked.length < n && keys.some((k) => strata.get(k)?.length))
    for (const k of keys) {
      const next = strata.get(k)?.shift();
      if (next && picked.length < n) picked.push(next);
    }
  if (!picked.length) throw new FitError("nothing to freeze yet: no profiled ticket has a final outcome (radar fit report)");
  const now = nowMs();
  return tx(db, () => {
    if (o.replace) reference.clear(db);
    const rows = picked.map((id): reference.ReferenceRow => {
      const p = prof.get(id) as profiles.ProfileRow;
      const out = outcomes.get(db, id, LABEL) as outcomes.OutcomeRow;
      const t = getTicket(db, id);
      return {
        ticket: id,
        frozen_at: now,
        kind: p.kind,
        facets: p.facets,
        difficulty: p.difficulty,
        scorer: p.scorer,
        size: p.size,
        title: t?.title ?? "",
        brief: t?.brief ?? "",
        diff: diffOf(db, id, t?.branch ?? null),
        grade: out.grade,
        pass: out.pass,
        label: out.label,
      };
    });
    for (const r of rows) reference.insert(db, r);
    event(db, actor, "fit_reference_frozen", null, { tickets: rows.length, label: LABEL, scorer: SCORER });
    return rows;
  });
}

export type Moved = { ticket: string; kind: string; was: number; now: number };
export type Drift = {
  scorer: string;
  n: number;
  /** The mean of now − was over the set. */
  shift: number | null;
  /** Spearman's rank correlation of was and now. */
  rank: number | null;
  drifted: boolean;
  moved: Moved[];
  /** Tickets whose kind is no longer known, left out. */
  skipped: string[];
};

/** Scores the reference set again with the current scorer from its frozen facets, and says how far it moved. */
export function rescore(db: Db): Drift {
  const rows = reference.all(db);
  const moved: Moved[] = [];
  const skipped: string[] = [];
  for (const r of rows) {
    const kind = kindOf(r.kind);
    if (!kind) {
      skipped.push(r.ticket);
      continue;
    }
    moved.push({ ticket: r.ticket, kind: r.kind, was: r.difficulty, now: difficultyOf(kind, r.facets) });
  }
  const shift = moved.length ? moved.reduce((s, m) => s + (m.now - m.was), 0) / moved.length : null;
  const rank = spearman(
    moved.map((m) => m.was),
    moved.map((m) => m.now),
  );
  return {
    scorer: SCORER,
    n: moved.length,
    shift,
    rank,
    drifted: (shift !== null && Math.abs(shift) > DRIFT_SHIFT) || (rank !== null && rank < DRIFT_RANK),
    moved: moved.sort((a, b) => Math.abs(b.now - b.was) - Math.abs(a.now - a.was)),
    skipped,
  };
}

export function driftText(d: Drift): string {
  if (!d.n && !d.skipped.length) return "No reference set yet: radar fit reference freeze [--n 80].";
  const lines = [
    `Re-scored ${d.n} reference ticket(s) with ${d.scorer}: mean shift ${d.shift === null ? "-" : d.shift.toFixed(1)} points, rank correlation ${d.rank === null ? "-" : d.rank.toFixed(2)}.`,
    d.drifted
      ? `Drift: a shift past ${DRIFT_SHIFT} points or a rank correlation under ${DRIFT_RANK}. Fix the scorer before trusting new scores.`
      : `No drift (shift within ${DRIFT_SHIFT} points, rank correlation at least ${DRIFT_RANK}).`,
  ];
  const big = d.moved.filter((m) => m.now !== m.was).slice(0, 10);
  if (big.length) lines.push("Moved most:", ...big.map((m) => `  ${m.ticket} ${m.kind}: ${m.was} → ${m.now}`));
  if (d.skipped.length) lines.push(`Left out (their kind isn't loaded): ${d.skipped.join(", ")}.`);
  return lines.join("\n");
}
