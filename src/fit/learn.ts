// Learning abilities (docs/plans/matching.md, "A configuration's ability", "Pooling sparse data"): each
// configuration's ability per kind of work and its horizon, fit from graded outcomes, pooled in layers so each run
// teaches more than its own cell. Pure: no database, same input, same numbers.
//
//   ability(harness, connection, model, effort, kind) = model_kind + harness + harness×model + model×effort + connection
//   horizon(harness, model)                           = model_horizon + harness_horizon
//   P(pass) = σ((ability − difficulty) / 10) × σ((horizon − size) / 10)     (a task with no size: the first factor)
//
// Every term has a Gaussian prior: model_kind's from public sources when one matched (worth a few runs), the rest 0,
// harness×model and connection held hard to it. The estimate is the posterior's mode (MAP), found by Fisher scoring
// (Newton's method with the expected Hessian, which stays positive definite for the product), and its uncertainty is
// the Laplace approximation: the inverse of that Hessian at the mode. Horizon is kept per model and harness, not per
// kind: too few outcomes per kind and size to learn more.

/** A configuration as the fit sees it: `model` is its canonical id where one is known, `account` its connection
 *  (`harness/connection`), `effort` empty when the run took the ticket's. */
export type Config = { route: string; harness: string; account: string; model: string; effort: string };
/** One graded outcome: the configuration its work ran on, the ticket's profile, and pass or fail. */
export type Obs = Config & { kind: string; difficulty: number; size: number | null; pass: 0 | 1 };
export type Gauss = { mean: number; sd: number };

/** A model's ability at a kind with no prior from any source: wide, so a few runs move it. */
export const DEFAULT_ABILITY: Gauss = { mean: 50, sd: 30 };
/** A model's horizon with no prior: half of its work about an hour long done, give or take two doublings. */
export const DEFAULT_HORIZON: Gauss = { mean: 60, sd: 20 };
/** How far each layer may sit from 0 before the data says so. */
export const SPREAD = { harness: 8, harnessModel: 4, effort: 6, connection: 3, harnessHorizon: 8 } as const;
/** Points between ability and ceiling: σ(1.4) ≈ 0.8, the chance at the ceiling. The same between horizon's middle and
 *  its 80% point. */
export const CEILING_GAP = 14;
/** The 20th percentile of a normal, in standard deviations below its mean. */
const Z20 = 0.8416;

/** A prior worth `w` runs, as a standard deviation on the 1–100 scale: one run near even odds is worth 1/400 of
 *  precision (σ'(0)² / σ(0)(1−σ(0)) / 10²), so `w` runs give sd = 20/√w. */
export const sdOfWeight = (w: number): number => 20 / Math.sqrt(Math.max(w, 1e-6));

export type LearnInput = {
  outcomes: Obs[];
  /** Configurations to report besides those that ran: a role's list, say, with no runs yet. */
  configs?: Config[];
  /** Kinds to report each configuration at, besides those it ran. */
  kinds?: string[];
  /** The prior on a model's ability at a kind, when a source gave one. */
  ability?: (model: string, kind: string) => Gauss | null;
  /** The prior on a model's horizon (its 50% point), when a source gave one. */
  horizon?: (model: string) => Gauss | null;
};

export type Ability = {
  route: string;
  kind: string;
  /** Where it does work of this difficulty half the time, and the sd of that. */
  ability: number;
  sd: number;
  /** The difficulty it does 80% of the time, and that at its 20th percentile: what choosing may lean on. */
  ceiling: number;
  ceiling20: number;
  /** The size it does 80% of the time (beside the difficulty factor), its sd, and its 20th percentile. */
  horizon: number;
  horizonSd: number;
  horizon20: number;
  /** Outcomes of this configuration at this kind, and of its model at this kind on any configuration. */
  runs: number;
  modelRuns: number;
};
export type Learned = { abilities: Ability[]; iterations: number; logPosterior: number };

const sigmoid = (z: number) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
const round1 = (n: number) => Math.round(n * 10) / 10;

type Term = [key: string, mean: number, sd: number];

/** The parameters, each with its prior, in the order first met. */
class Space {
  readonly index = new Map<string, number>();
  readonly mean: number[] = [];
  readonly sd: number[] = [];
  at([key, mean, sd]: Term): number {
    let i = this.index.get(key);
    if (i === undefined) {
      i = this.mean.length;
      this.index.set(key, i);
      this.mean.push(mean);
      this.sd.push(sd);
    }
    return i;
  }
  get size() {
    return this.mean.length;
  }
}

/** L with L·Lᵀ = a (row-major n×n, symmetric positive definite). */
function cholesky(a: Float64Array, n: number): Float64Array {
  const l = new Float64Array(n * n);
  for (let j = 0; j < n; j++) {
    let d = a[j * n + j] as number;
    for (let k = 0; k < j; k++) d -= (l[j * n + k] as number) ** 2;
    const ljj = Math.sqrt(Math.max(d, 1e-12));
    l[j * n + j] = ljj;
    for (let i = j + 1; i < n; i++) {
      let s = a[i * n + j] as number;
      for (let k = 0; k < j; k++) s -= (l[i * n + k] as number) * (l[j * n + k] as number);
      l[i * n + j] = s / ljj;
    }
  }
  return l;
}
/** y with L·y = b. */
function forward(l: Float64Array, n: number, b: Float64Array): Float64Array {
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i] as number;
    for (let k = 0; k < i; k++) s -= (l[i * n + k] as number) * (y[k] as number);
    y[i] = s / (l[i * n + i] as number);
  }
  return y;
}
/** x with L·Lᵀ·x = b. */
function solve(l: Float64Array, n: number, b: Float64Array): Float64Array {
  const y = forward(l, n, b);
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i] as number;
    for (let k = i + 1; k < n; k++) s -= (l[k * n + i] as number) * (x[k] as number);
    x[i] = s / (l[i * n + i] as number);
  }
  return x;
}

export function learn(input: LearnInput): Learned {
  const abilityPrior = (model: string, kind: string): Gauss => input.ability?.(model, kind) ?? DEFAULT_ABILITY;
  const horizonPrior = (model: string): Gauss => input.horizon?.(model) ?? DEFAULT_HORIZON;
  const abilityTerms = (c: Config, kind: string): Term[] => {
    const p = abilityPrior(c.model, kind);
    return [
      [`m\u0000${c.model}\u0000${kind}`, p.mean, p.sd],
      [`h\u0000${c.harness}`, 0, SPREAD.harness],
      [`hm\u0000${c.harness}\u0000${c.model}`, 0, SPREAD.harnessModel],
      [`e\u0000${c.model}\u0000${c.effort}`, 0, SPREAD.effort],
      [`c\u0000${c.account}`, 0, SPREAD.connection],
    ];
  };
  const horizonTerms = (c: Config): Term[] => {
    const p = horizonPrior(c.model);
    return [
      [`H\u0000${c.model}`, p.mean, p.sd],
      [`hh\u0000${c.harness}`, 0, SPREAD.harnessHorizon],
    ];
  };

  const space = new Space();
  const rows = input.outcomes.map((o) => ({
    s: abilityTerms(o, o.kind).map((t) => space.at(t)),
    t: o.size === null ? [] : horizonTerms(o).map((t) => space.at(t)),
    d: o.difficulty,
    z: o.size ?? 0,
    y: o.pass,
  }));
  const n = space.size;
  const mu = Float64Array.from(space.mean);
  const prec = Float64Array.from(space.sd, (s) => 1 / (s * s));
  let x: Float64Array = Float64Array.from(mu);

  const prob = (v: Float64Array, r: (typeof rows)[number]) => {
    let th = 0;
    for (const j of r.s) th += v[j] as number;
    const a = sigmoid((th - r.d) / 10);
    let b = 1;
    if (r.t.length) {
      let h = 0;
      for (const j of r.t) h += v[j] as number;
      b = sigmoid((h - r.z) / 10);
    }
    return { a, b, p: Math.min(1 - 1e-12, Math.max(1e-12, a * b)) };
  };
  const logPost = (v: Float64Array) => {
    let s = 0;
    for (const r of rows) {
      const { p } = prob(v, r);
      s += r.y ? Math.log(p) : Math.log(1 - p);
    }
    for (let j = 0; j < n; j++) s -= 0.5 * (prec[j] as number) * ((v[j] as number) - (mu[j] as number)) ** 2;
    return s;
  };
  /** The gradient of the log posterior and its expected negative Hessian (the Fisher information plus the priors'). */
  const curvature = (v: Float64Array) => {
    const g = new Float64Array(n);
    const f = new Float64Array(n * n);
    for (let j = 0; j < n; j++) {
      g[j] = -(prec[j] as number) * ((v[j] as number) - (mu[j] as number));
      f[j * n + j] = prec[j] as number;
    }
    for (const r of rows) {
      const { a, b, p } = prob(v, r);
      const q = p * (1 - p);
      const res = (r.y - p) / q;
      const da = ((a * (1 - a)) / 10) * b;
      const db = ((b * (1 - b)) / 10) * a;
      const idx = [...r.s, ...r.t];
      const dp = [...r.s.map(() => da), ...r.t.map(() => db)];
      for (let u = 0; u < idx.length; u++) {
        const i = idx[u] as number;
        g[i] = (g[i] as number) + res * (dp[u] as number);
        for (let w = 0; w < idx.length; w++) {
          const k = idx[w] as number;
          f[i * n + k] = (f[i * n + k] as number) + ((dp[u] as number) * (dp[w] as number)) / q;
        }
      }
    }
    return { g, f };
  };

  let iterations = 0;
  let current = logPost(x);
  let l: Float64Array = new Float64Array(0);
  for (; iterations < 100 && n > 0; iterations++) {
    const { g, f } = curvature(x);
    l = cholesky(f, n);
    const delta = solve(l, n, g);
    let step = 1;
    let next = x;
    let value = current;
    for (; step > 1e-4; step /= 2) {
      next = x.map((v, j) => v + step * (delta[j] as number));
      value = logPost(next);
      if (value >= current - 1e-9) break;
    }
    if (step <= 1e-4) break;
    const moved = Math.max(...delta.map((d) => Math.abs(step * d)));
    x = next;
    current = value;
    if (moved < 1e-6) {
      iterations++;
      break;
    }
  }
  if (n > 0) l = cholesky(curvature(x).f, n);

  /** The mean and variance of a sum of terms: from the fit for terms it has, from their priors for the rest. */
  const combine = (terms: Term[]) => {
    let mean = 0;
    let variance = 0;
    const a = new Float64Array(n);
    let any = false;
    for (const t of terms) {
      const j = space.index.get(t[0]);
      if (j === undefined) {
        mean += t[1];
        variance += t[2] * t[2];
      } else {
        mean += x[j] as number;
        a[j] = 1;
        any = true;
      }
    }
    if (any) {
      const y = forward(l, n, a);
      for (const v of y) variance += v * v;
    }
    return { mean, sd: Math.sqrt(variance) };
  };

  const configs = new Map<string, Config>();
  const kindsOf = new Map<string, Set<string>>();
  const runs = new Map<string, number>();
  const modelRuns = new Map<string, number>();
  for (const o of input.outcomes) {
    if (!configs.has(o.route)) configs.set(o.route, o);
    kindsOf.set(o.route, (kindsOf.get(o.route) ?? new Set()).add(o.kind));
    runs.set(`${o.route}\u0000${o.kind}`, (runs.get(`${o.route}\u0000${o.kind}`) ?? 0) + 1);
    modelRuns.set(`${o.model}\u0000${o.kind}`, (modelRuns.get(`${o.model}\u0000${o.kind}`) ?? 0) + 1);
  }
  for (const c of input.configs ?? []) if (!configs.has(c.route)) configs.set(c.route, c);

  const abilities: Ability[] = [];
  for (const c of [...configs.values()].sort((p, q) => p.route.localeCompare(q.route))) {
    const kinds = [...new Set([...(input.kinds ?? []), ...(kindsOf.get(c.route) ?? [])])].sort();
    const h = combine(horizonTerms(c));
    for (const kind of kinds) {
      const ab = combine(abilityTerms(c, kind));
      abilities.push({
        route: c.route,
        kind,
        ability: round1(ab.mean),
        sd: round1(ab.sd),
        ceiling: round1(ab.mean - CEILING_GAP),
        ceiling20: round1(ab.mean - CEILING_GAP - Z20 * ab.sd),
        horizon: round1(h.mean - CEILING_GAP),
        horizonSd: round1(h.sd),
        horizon20: round1(h.mean - CEILING_GAP - Z20 * h.sd),
        runs: runs.get(`${c.route}\u0000${kind}`) ?? 0,
        modelRuns: modelRuns.get(`${c.model}\u0000${kind}`) ?? 0,
      });
    }
  }
  return { abilities, iterations, logPosterior: current };
}
