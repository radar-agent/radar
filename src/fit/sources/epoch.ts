// Epoch AI's benchmark data (https://epoch.ai/benchmarks, CC BY 4.0), the backbone of the priors: its Capabilities
// Index (ECI, an IRT fit across benchmarks) as a prior for every kind of work, benchmarks mapped to the kinds they
// measure, and METR's time horizons for horizon. One zip, refreshed daily by Epoch. A benchmark is put on Radar's
// scale through the ECI: across the models both name, ECI is fit as a line of the benchmark's score, so a model's
// score gives the ECI it implies, and ECI maps to ability by ECI_TO_ABILITY until Radar's own runs calibrate it.
import { type AbilityPrior, type AbilityPriorSource, canonicalModel, type Fetch } from "../../harness/priors.ts";
import { csvRecords } from "../../lib/csv.ts";
import { parseWhen } from "../../lib/time.ts";
import { unzip } from "../../lib/zip.ts";

export const EPOCH_URL = "https://epoch.ai/data/benchmark_data.zip";
const ECI_FILE = "epoch_capabilities_index/eci_scores.csv";

/** A model's ability on Radar's scale from its ECI, before calibration: frontier models (ECI 170) near 75, so their
 *  ceiling is change across subsystems; ECI 140 near 45. One ECI point is one point here. */
export const eciToAbility = (eci: number): number => 55 + (eci - 150);

type Bench = {
  file: string;
  name: string;
  kind: string;
  column: string;
  /** Columns that say when it was measured, first present wins. */
  dates: string[];
  scaffold?: boolean;
  saturated?: boolean;
  vendor?: (r: Record<string, string>) => boolean;
};
/** The benchmarks read, each mapped to the kind of work it measures. */
export const BENCHMARKS: Bench[] = [
  {
    file: "terminalbench_external.csv",
    name: "Terminal-Bench",
    kind: "code",
    column: "Accuracy mean",
    dates: ["Run date", "Release date"],
    scaffold: true,
    vendor: (r) => Boolean(r["Agent Org"]) && r["Agent Org"] === r["Model Org"],
  },
  {
    file: "swe_bench_verified.csv",
    name: "SWE-bench Verified",
    kind: "code",
    column: "mean_score",
    dates: ["Started at", "Release date"],
    saturated: true,
  },
  {
    file: "deepresearchbench_external.csv",
    name: "DeepResearch Bench",
    kind: "research",
    column: "Average score",
    dates: ["Release date"],
  },
  { file: "gdpval_external.csv", name: "GDPval", kind: "writing", column: "Win Rate (%)", dates: ["Release date"] },
];
const METR = { file: "metr_time_horizons_external.csv", name: "METR time horizon", column: "Time horizon", dates: ["Release date"] };
/** What each kind of prior is worth in runs, before discounts. */
const WEIGHT = { eci: 4, benchmark: 3, horizon: 3 } as const;

const num = (s: string | undefined): number | null => {
  if (s === undefined || s.trim() === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const when = (r: Record<string, string>, cols: string[], fallback: number): number => {
  for (const c of cols) {
    try {
      const t = parseWhen(r[c]?.trim() || null);
      if (t !== null) return t;
    } catch {}
  }
  return fallback;
};
const clampMean = (n: number) => Math.round(Math.max(1, Math.min(120, n)) * 10) / 10;

/** Each model's best row of a benchmark (the highest score of any version or agent), by canonical id. */
function bestByModel(rows: Record<string, string>[], column: string, modelCol = "Model version") {
  const out = new Map<string, { score: number; row: Record<string, string> }>();
  for (const r of rows) {
    const score = num(r[column]);
    const id = canonicalModel(r[modelCol] ?? "");
    if (score === null || !id) continue;
    const had = out.get(id);
    if (!had || score > had.score) out.set(id, { score, row: r });
  }
  return out;
}

/** The line eci = a + b·score through the models in both, by least squares; null with fewer than 5, or a line that
 *  doesn't rise. */
function line(pairs: [number, number][]): { a: number; b: number } | null {
  if (pairs.length < 5) return null;
  const mx = pairs.reduce((s, [x]) => s + x, 0) / pairs.length;
  const my = pairs.reduce((s, [, y]) => s + y, 0) / pairs.length;
  let sxy = 0;
  let sxx = 0;
  for (const [x, y] of pairs) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
  }
  if (!(sxx > 0) || !(sxy > 0)) return null;
  const b = sxy / sxx;
  return { a: my - b * mx, b };
}

/** The priors in Epoch's zip, as read (`files`: its files by path). */
export function epochPriors(files: Map<string, Buffer>, now: number): AbilityPrior[] {
  const text = (f: string) => files.get(f)?.toString("utf8") ?? "";
  const out: AbilityPrior[] = [];
  const eci = new Map<string, number>();
  for (const r of csvRecords(text(ECI_FILE))) {
    const v = num(r.eci);
    const id = canonicalModel(r.Model ?? "");
    if (v === null || !id || eci.has(id)) continue;
    eci.set(id, v);
    out.push({
      model: id,
      kind: "*",
      axis: "ability",
      mean: clampMean(eciToAbility(v)),
      weight: WEIGHT.eci,
      benchmark: "Epoch Capabilities Index",
      score: v,
      measured: now,
    });
  }
  for (const b of BENCHMARKS) {
    const best = bestByModel(csvRecords(text(b.file)), b.column);
    const fit = line([...best].flatMap(([id, { score }]) => (eci.has(id) ? [[score, eci.get(id) as number] as [number, number]] : [])));
    if (!fit) continue;
    for (const [id, { score, row }] of best)
      out.push({
        model: id,
        kind: b.kind,
        axis: "ability",
        mean: clampMean(eciToAbility(fit.a + fit.b * score)),
        weight: WEIGHT.benchmark,
        benchmark: b.name,
        score,
        measured: when(row, b.dates, now),
        ...(b.scaffold ? { scaffold: true } : {}),
        ...(b.saturated ? { saturated: true } : {}),
        ...(b.vendor?.(row) ? { vendor: true } : {}),
      });
  }
  for (const [id, { score, row }] of bestByModel(csvRecords(text(METR.file)), METR.column))
    if (score > 0)
      out.push({
        model: id,
        kind: "*",
        axis: "horizon",
        mean: clampMean(10 * Math.log2(score)),
        weight: WEIGHT.horizon,
        benchmark: METR.name,
        score,
        measured: when(row, METR.dates, now),
      });
  return out;
}

const WANTED = new Set([ECI_FILE, METR.file, ...BENCHMARKS.map((b) => b.file)]);

export const EPOCH: AbilityPriorSource = {
  id: "epoch",
  label: "Epoch AI",
  doc: "Epoch AI's benchmark data: its Capabilities Index for every kind, Terminal-Bench and SWE-bench Verified for code, DeepResearch Bench for research, GDPval for writing, METR's time horizons for horizon",
  credit: "Epoch AI, 'Capabilities & benchmarking', https://epoch.ai/benchmarks (CC BY 4.0)",
  async fetch(get: Fetch, now: number) {
    const r = await get(EPOCH_URL, { signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`${EPOCH_URL}: HTTP ${r.status}`);
    return epochPriors(
      unzip(new Uint8Array(await r.arrayBuffer()), (n) => WANTED.has(n)),
      now,
    );
  },
};
