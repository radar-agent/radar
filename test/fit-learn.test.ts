// Learning abilities, step 2 of docs/plans/matching.md: the pooled fit recovers abilities it generated data from,
// shrinks a thin configuration toward its model, lets a prior move a configuration with no runs and lets ~30 runs
// overwhelm it, and is fast and deterministic; the off-policy estimate judges a policy from logged decisions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { best, type Logged, prefer, snips } from "../src/fit/ips.ts";
import { type Config, learn, type Obs, sdOfWeight } from "../src/fit/learn.ts";

/** A seeded generator (mulberry32), so every run draws the same data. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

const config = (harness: string, connection: string, model: string, effort = ""): Config => ({
  route: `${harness}/${connection}/${model}${effort ? `@${effort}` : ""}`,
  harness,
  account: `${harness}/${connection}`,
  model,
  effort,
});

/** `n` outcomes of `c` at `kind`, drawn from a true ability and horizon. */
function draw(r: () => number, c: Config, kind: string, n: number, ability: number, horizon: number | null): Obs[] {
  return Array.from({ length: n }, () => {
    const difficulty = Math.round(10 + r() * 80);
    const size = horizon === null ? null : Math.round(30 + r() * 60);
    const p = sigmoid((ability - difficulty) / 10) * (size === null || horizon === null ? 1 : sigmoid((horizon - size) / 10));
    return { ...c, kind, difficulty, size, pass: r() < p ? 1 : 0 };
  });
}
const at = (l: ReturnType<typeof learn>, route: string, kind = "code") => {
  const a = l.abilities.find((x) => x.route === route && x.kind === kind);
  assert.ok(a, `${route} has an ability at ${kind}`);
  return a;
};

test("the fit recovers the abilities and horizons the outcomes were drawn from, each with its uncertainty", () => {
  const r = rng(7);
  const strong = config("claude", "subscription", "big-model", "high");
  const weak = config("pi", "openrouter", "small-model");
  const strongPi = config("pi", "openrouter", "big-model");
  const obs = [...draw(r, strong, "code", 500, 70, 75), ...draw(r, weak, "code", 500, 40, 55), ...draw(r, strongPi, "code", 300, 70, 75)];
  const l = learn({ outcomes: obs });
  for (const [c, ability, horizon] of [
    [strong, 70, 75],
    [weak, 40, 55],
    [strongPi, 70, 75],
  ] as const) {
    const a = at(l, c.route);
    assert.ok(Math.abs(a.ability - ability) < 6, `${c.route}: ability ${a.ability}, drawn from ${ability}`);
    assert.ok(Math.abs(a.horizon + 14 - horizon) < 10, `${c.route}: horizon's middle ${a.horizon + 14}, drawn from ${horizon}`);
    assert.equal(a.ceiling, Math.round((a.ability - 14) * 10) / 10);
    assert.ok(a.ceiling20 < a.ceiling, "the 20th percentile is below the mean");
    assert.ok(a.sd > 0 && a.sd < 8, `a few hundred runs pin it down (sd ${a.sd})`);
  }
  assert.deepEqual(learn({ outcomes: obs }), l, "the same data gives the same numbers");
});

test("a configuration with 2 runs sits near its model's ability on other configurations, with wider uncertainty", () => {
  const r = rng(11);
  const main = config("claude", "subscription", "mid-model", "medium");
  const thin = config("pi", "openrouter", "mid-model", "medium");
  // Another model on both harnesses tells the fit what pi does apart from any one model.
  const other = config("claude", "subscription", "other-model");
  const otherPi = config("pi", "openrouter", "other-model");
  // The thin configuration failed both its runs, on work its model passes about 4 times in 5.
  const two: Obs[] = [
    { ...thin, kind: "code", difficulty: 45, size: null, pass: 0 },
    { ...thin, kind: "code", difficulty: 50, size: null, pass: 0 },
  ];
  const l = learn({
    outcomes: [
      ...draw(r, main, "code", 200, 65, null),
      ...draw(r, other, "code", 200, 50, null),
      ...draw(r, otherPi, "code", 200, 50, null),
      ...two,
    ],
  });
  const m = at(l, main.route);
  const t = at(l, thin.route);
  assert.ok(m.ability - t.ability < 10, `pooled: ${t.ability} stays near its model's ${m.ability}, not the 2 failures alone`);
  assert.ok(t.ability < m.ability, "the failures still pull it down a little");
  assert.ok(t.sd > m.sd, "and it's less certain");
  assert.equal(t.runs, 2);
  assert.equal(t.modelRuns, 202);

  const alone = learn({ outcomes: two });
  assert.ok(
    at(alone, thin.route).ability < t.ability - 15,
    `without the model's other runs, 2 failures say much more (${at(alone, thin.route).ability})`,
  );
});

test("a prior moves a configuration with no runs, and about 30 runs overwhelm it", () => {
  const fresh = config("claude", "subscription", "new-model", "high");
  const prior = { mean: 75, sd: sdOfWeight(4) };
  const none = learn({ outcomes: [], configs: [fresh], kinds: ["code"] });
  const withPrior = learn({ outcomes: [], configs: [fresh], kinds: ["code"], ability: (m) => (m === "new-model" ? prior : null) });
  assert.equal(at(none, fresh.route).ability, 50, "no prior: the default");
  assert.equal(at(withPrior, fresh.route).ability, 75, "the prior is its ability until it runs");
  assert.equal(at(withPrior, fresh.route).runs, 0);
  assert.ok(at(withPrior, fresh.route).sd < at(none, fresh.route).sd, "and it's narrower than no prior");

  const r = rng(3);
  const obs = draw(r, fresh, "code", 32, 40, null);
  const ran = learn({ outcomes: obs, ability: (m) => (m === "new-model" ? prior : null) });
  const got = at(ran, fresh.route).ability;
  assert.ok(Math.abs(got - 40) < Math.abs(got - 75), `32 runs drawn at 40 win over a prior of 75 (got ${got})`);
  assert.ok(got < 52, `got ${got}`);
});

test("about 2,000 outcomes fit well under a second", () => {
  const r = rng(5);
  const models = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"];
  const kinds = ["code", "review", "research", "writing", "planning"];
  const obs: Obs[] = [];
  for (const [i, m] of models.entries())
    for (const h of ["claude", "pi", "codex"])
      for (const e of ["", "low", "high"])
        obs.push(...draw(r, config(h, "conn", m, e), kinds[(i + e.length) % 5] as string, 28, 30 + 5 * i, 60));
  assert.ok(obs.length > 1900, `${obs.length} outcomes`);
  const t0 = performance.now();
  const l = learn({ outcomes: obs, kinds });
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `took ${Math.round(ms)}ms`);
  assert.ok(l.abilities.length >= 72 * 5);
});

test("the off-policy estimate: a policy that prefers what passed more is judged from logged decisions with their chances", () => {
  const r = rng(9);
  const rows: Logged[] = [];
  for (let i = 0; i < 2000; i++) {
    const a = r() < 0.7 ? "cheap" : "dear";
    rows.push({
      ticket: `T-${i}`,
      route: a,
      p: a === "cheap" ? 0.7 : 0.3,
      candidates: ["cheap", "dear"],
      kind: "code",
      difficulty: 40,
      size: null,
      pass: r() < (a === "cheap" ? 0.5 : 0.9) ? 1 : 0,
    });
  }
  rows.push({ ticket: "T-x", route: "cheap", p: null, candidates: ["cheap"], kind: null, difficulty: null, size: null, pass: 1 });
  const dear = snips(rows, prefer("dear"));
  assert.ok(dear.estimate !== null && Math.abs(dear.estimate - 0.9) < 0.04, `always dear: ${dear.estimate}`);
  assert.ok(dear.logged !== null && Math.abs(dear.logged - (0.7 * 0.5 + 0.3 * 0.9)) < 0.04, `as logged: ${dear.logged}`);
  assert.equal(dear.unknown, 1, "a decision with no known chance is left out");
  const dearPicks = rows.filter((d) => d.p !== null && d.route === "dear").length;
  assert.ok(Math.abs(dear.ess - dearPicks) < 1, "the effective sample is the decisions it could have made");
  const asLogged = snips(rows, (d) => ({ cheap: 0.7, dear: 0.3, [d.route]: d.route === "cheap" ? 0.7 : 0.3 }));
  assert.ok(
    asLogged.estimate !== null && Math.abs(asLogged.estimate - (asLogged.logged as number)) < 1e-9,
    "the logged policy estimates itself",
  );
  const rated = snips(
    rows,
    best((c) => (c === "dear" ? 0.9 : 0.5)),
  );
  assert.equal(rated.estimate, dear.estimate, "choosing by a rating that favours dear is always-dear");
});
