// `radar fit report`: graded outcomes by kind and 20-point band of difficulty and of size, and how well difficulty
// predicted pass or fail (AUC), against what prediction from the brief alone reaches in the literature.

import type { Db } from "../data/db.ts";
import * as outcomes from "./data/fit-outcomes.ts";
import * as profiles from "./data/fit-profiles.ts";
import { LABEL } from "./outcome.ts";
import { minutesText } from "./profile.ts";

/** What predicting success from a task's brief alone reaches (docs/plans/matching.md, "What the field has settled on"). */
export const BRIEF_CEILING = [0.72, 0.79] as const;

/** The 20-point band a score falls in: `1–20`, `21–40`, … `81–100`. */
export const band = (n: number): string => {
  const lo = Math.min(80, Math.floor((Math.max(1, n) - 1) / 20) * 20);
  return `${lo + 1}–${lo + 20}`;
};

/** The area under the ROC curve of `score` separating fails (higher expected) from passes: the chance a random fail
 *  scored above a random pass, ties half. Null when either side is empty. */
export function auc(fails: number[], passes: number[]): number | null {
  if (!fails.length || !passes.length) return null;
  let wins = 0;
  for (const f of fails) for (const p of passes) wins += f > p ? 1 : f === p ? 0.5 : 0;
  return wins / (fails.length * passes.length);
}

/** Spearman's rank correlation of two paired lists (ties take their average rank); 1 when both are constant and equal. */
export function spearman(a: number[], b: number[]): number | null {
  if (a.length !== b.length || a.length < 2) return null;
  const ranks = (xs: number[]) => {
    const order = xs.map((x, i) => [x, i] as const).sort((p, q) => p[0] - q[0]);
    const r = new Array<number>(xs.length);
    for (let i = 0; i < order.length; ) {
      let j = i;
      while (j + 1 < order.length && order[j + 1]?.[0] === order[i]?.[0]) j++;
      for (let k = i; k <= j; k++) r[order[k]?.[1] as number] = (i + j) / 2 + 1;
      i = j + 1;
    }
    return r;
  };
  const ra = ranks(a);
  const rb = ranks(b);
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const ma = mean(ra);
  const mb = mean(rb);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < ra.length; i++) {
    const x = (ra[i] as number) - ma;
    const y = (rb[i] as number) - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  if (!da || !db) return a.every((x, i) => x === b[i]) ? 1 : null;
  return num / Math.sqrt(da * db);
}

export type Cell = { n: number; pass: number; grade: number; pending: number };
export type FitReport = {
  label: string;
  since: number;
  graded: number;
  unprofiled: number;
  byKind: { kind: string; band: string; cell: Cell }[];
  bySize: { band: string; cell: Cell }[];
  /** Difficulty against pass or fail, over profiled outcomes no longer pending. */
  auc: { value: number | null; fails: number; passes: number };
};

export function fitReport(db: Db, since: number): FitReport {
  const rows = outcomes.since(db, LABEL, since);
  const prof = profiles.latestOf(
    db,
    rows.map((r) => r.ticket),
  );
  const add = (m: Map<string, Cell>, key: string, o: outcomes.OutcomeRow) => {
    const c = m.get(key) ?? { n: 0, pass: 0, grade: 0, pending: 0 };
    c.n++;
    c.pass += o.pass;
    c.grade += o.grade;
    c.pending += o.pending;
    m.set(key, c);
  };
  const byKind = new Map<string, Cell>();
  const bySize = new Map<string, Cell>();
  const fails: number[] = [];
  const passes: number[] = [];
  let unprofiled = 0;
  for (const o of rows) {
    const p = prof.get(o.ticket);
    if (!p) {
      unprofiled++;
      continue;
    }
    add(byKind, `${p.kind}\u0000${band(p.difficulty)}`, o);
    if (p.size !== null) add(bySize, band(p.size), o);
    if (!o.pending) (o.pass ? passes : fails).push(p.difficulty);
  }
  const avg = (c: Cell): Cell => ({ ...c, grade: c.n ? c.grade / c.n : 0 });
  return {
    label: LABEL,
    since,
    graded: rows.length,
    unprofiled,
    byKind: [...byKind]
      .map(([k, c]) => {
        const [kind, b] = k.split("\u0000") as [string, string];
        return { kind, band: b, cell: avg(c) };
      })
      .sort((x, y) => x.kind.localeCompare(y.kind) || Number.parseInt(x.band, 10) - Number.parseInt(y.band, 10)),
    bySize: [...bySize]
      .map(([b, c]) => ({ band: b, cell: avg(c) }))
      .sort((x, y) => Number.parseInt(x.band, 10) - Number.parseInt(y.band, 10)),
    auc: { value: auc(fails, passes), fails: fails.length, passes: passes.length },
  };
}

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "-");
const cellText = (c: Cell) =>
  `${String(c.n).padStart(4)}  pass ${pct(c.pass, c.n).padStart(4)}  grade ${c.grade.toFixed(2)}${c.pending ? `  (${c.pending} pending)` : ""}`;
/** The expert time a size band spans: 41–60 is 16m to 1h4m. */
const sizeTime = (b: string) => {
  const lo = Number.parseInt(b, 10);
  return `${minutesText(2 ** ((lo - 1) / 10))}–${minutesText(2 ** ((lo + 19) / 10))}`;
};

export function fitReportText(r: FitReport): string {
  const lines = [
    `Outcomes graded with ${r.label}: ${r.graded}${r.unprofiled ? ` (${r.unprofiled} with no profile, left out below)` : ""}.`,
  ];
  if (!r.byKind.length) {
    lines.push("No profiled work has ended yet: file tickets with --kind, --facets and --size (radar fit kinds).");
    return lines.join("\n");
  }
  lines.push("", "By kind and difficulty:");
  for (const x of r.byKind) lines.push(`  ${x.kind.padEnd(10)} ${x.band.padEnd(7)} ${cellText(x.cell)}`);
  if (r.bySize.length) {
    lines.push("", "By size:");
    for (const x of r.bySize) lines.push(`  ${x.band.padEnd(7)} ${`(${sizeTime(x.band)})`.padEnd(14)} ${cellText(x.cell)}`);
  }
  const a = r.auc;
  lines.push(
    "",
    a.value === null
      ? `How well difficulty predicts the outcome: not yet (${a.fails} failed and ${a.passes} passed, final; it needs both).`
      : `How well difficulty predicts the outcome: AUC ${a.value.toFixed(2)} over ${a.fails + a.passes} final outcomes (${a.fails} failed). 0.5 is chance; prediction from the brief alone reaches ${BRIEF_CEILING[0]}–${BRIEF_CEILING[1]}.`,
    "Configurations got different work by role and habit, so these numbers describe the work, not who's best at it.",
  );
  return lines.join("\n");
}
