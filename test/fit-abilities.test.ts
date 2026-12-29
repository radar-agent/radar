// Abilities, step 2 of docs/plans/matching.md, through the database: public sources read from recorded responses
// (never the network), priors joined to configurations by canonical id with a harness's alias resolved and unknown
// models left without one, discounts, the daily refit and its news when a ceiling moves, and the commands.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { parse } from "../src/cli/args.ts";
import { resolve, runIn } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { runJobs } from "../src/conductor/jobs.ts";
import { event } from "../src/data/db.ts";
import {
  combine,
  configOf,
  fitDue,
  latestFit,
  loggedDecisions,
  refit,
  refreshSources,
  resolveModel,
  weightOf,
} from "../src/fit/abilities.ts";
import * as factsTable from "../src/fit/data/fit-facts.ts";
import * as outcomes from "../src/fit/data/fit-outcomes.ts";
import * as priorsTable from "../src/fit/data/fit-priors.ts";
import * as profiles from "../src/fit/data/fit-profiles.ts";
import * as sources from "../src/fit/data/fit-sources.ts";
import { gradeDue, LABEL } from "../src/fit/outcome.ts";
import { EPOCH_URL } from "../src/fit/sources/epoch.ts";
import { MODELS_DEV_URL } from "../src/fit/sources/models-dev.ts";
import { OPENROUTER_URL } from "../src/fit/sources/openrouter.ts";
import { canonicalModel, type Fetch } from "../src/harness/priors.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { csvRecords } from "../src/lib/csv.ts";
import { nowMs } from "../src/lib/time.ts";
import { createTicket, setStatus } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "fit");
const fixture = (f: string) => readFileSync(join(FIXTURES, f));
/** The sources' recorded answers; any other URL, or one listed in `down`, fails as the network would. */
function recorded(down: string[] = []): Fetch & { asked: string[] } {
  const asked: string[] = [];
  const files: Record<string, string> = {
    [EPOCH_URL]: "epoch-benchmark-data.zip",
    [OPENROUTER_URL]: "openrouter-models.json",
    [MODELS_DEV_URL]: "models-dev.json",
  };
  const get = async (url: string) => {
    asked.push(url);
    const f = files[url];
    if (!f || down.includes(url)) return new Response("unavailable", { status: 503 });
    return new Response(fixture(f));
  };
  return Object.assign(get, { asked });
}

let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
});

const OPUS = "claude/subscription/opus@high";
const MYSTERY = "pi/openrouter/acme/mystery-model";

test("CSV as the sources write it: quoted fields with commas, doubled quotes and line breaks", () => {
  const text = 'Model version,Notes,score\r\nexample-1,"two lines\nand a ""quote"", too",0.5\nexample-2,,0.25\n\n';
  assert.deepEqual(csvRecords(text), [
    { "Model version": "example-1", Notes: 'two lines\nand a "quote", too', score: "0.5" },
    { "Model version": "example-2", Notes: "", score: "0.25" },
  ]);
});

test("canonical ids join every source's spelling of a model, and a harness's alias is its family's newest", () => {
  for (const id of [
    "Claude Opus 4.6",
    "anthropic/claude-opus-4.6",
    "claude-opus-4-6_high",
    "claude-opus-4-6-20260205",
    "openrouter/anthropic/claude-opus-4.6:free",
  ])
    assert.equal(canonicalModel(id), "claude-opus-4-6", id);
  const facts = [
    { model: "claude-opus-8", facts: { family: "claude-opus", released: "2026-05-01" } },
    { model: "claude-opus-9", facts: { family: "claude-opus", released: "2026-11-01" } },
  ];
  assert.equal(resolveModel("opus", facts), "claude-opus-9");
  assert.equal(resolveModel("opus", []), "opus", "with no facts the alias names nothing a source does: no prior");
  assert.equal(resolveModel("acme/mystery-model", facts), "mystery-model");
  assert.deepEqual(configOf(OPUS, facts), {
    route: OPUS,
    harness: "claude",
    account: "claude/subscription",
    model: "claude-opus-9",
    effort: "high",
  });
  assert.equal(configOf("script", []), null);
});

test("a prior is discounted for being vendor-reported, scaffold-bound, saturated or old, and all of a model's are worth at most 5 runs", () => {
  const now = Date.parse("2026-12-16T00:00:00Z");
  const fresh = Date.parse("2026-12-01T00:00:00Z");
  assert.equal(weightOf({ weight: 4, flags: [], measured_at: fresh }, now), 4);
  assert.equal(weightOf({ weight: 4, flags: ["scaffold"], measured_at: fresh }, now), 2);
  assert.equal(weightOf({ weight: 4, flags: ["vendor", "scaffold", "saturated"], measured_at: fresh }, now), 0.5);
  assert.equal(weightOf({ weight: 4, flags: [], measured_at: Date.parse("2026-01-01T00:00:00Z") }, now), 2, "older than 6 months");
  const row = (source: string, mean: number, weight: number) =>
    ({ source, mean, weight, flags: [], measured_at: fresh }) as unknown as priorsTable.PriorRow;
  assert.deepEqual(combine([row("a", 60, 4), row("b", 70, 4)], now), { mean: 65, weight: 5, sources: ["a", "b"] });
  assert.equal(combine([], now), null);
});

test("reading the sources stores Epoch's priors on Radar's scale and the facts sources' models, and a failed source keeps its last rows", async () => {
  sim = new Sim({ start: "2026-12-16T03:00:00Z" });
  const db = sim.db;
  const got = await refreshSources(db, recorded());
  assert.deepEqual(
    got.map((g) => [g.id, g.error]),
    [
      ["epoch", null],
      ["openrouter", null],
      ["models.dev", null],
    ],
  );
  const priors = priorsTable.all(db);
  const of = (model: string, benchmark: string) => priors.find((p) => p.model === model && p.benchmark === benchmark);
  const eci = of("claude-opus-9", "Epoch Capabilities Index");
  assert.ok(eci);
  assert.deepEqual([eci.kind, eci.axis, eci.mean, eci.score, eci.weight], ["*", "ability", 77, 172, 4], "ECI 172 is ability 77");
  const tb = of("example-large-3", "Terminal-Bench");
  assert.ok(tb, "a benchmark is mapped to its kind");
  assert.equal(tb.kind, "code");
  assert.equal(tb.score, 0.74, "each model's best result, of any agent");
  assert.deepEqual(tb.flags, ["vendor", "scaffold"], "its maker's own agent: vendor-reported and scaffold-bound");
  assert.deepEqual(of("example-medium-3", "Terminal-Bench")?.flags, ["scaffold"]);
  assert.deepEqual(of("example-medium-3", "SWE-bench Verified")?.flags, ["saturated"]);
  assert.ok(of("unlisted-model-7", "Terminal-Bench"), "a model only a benchmark names is put on the scale through the line");
  const metr = of("claude-opus-9", "METR time horizon");
  assert.deepEqual([metr?.axis, metr?.mean], ["horizon", 90], "512 minutes is size 90");
  assert.ok(!priors.some((p) => p.benchmark === "GDPval"), "a benchmark not in the zip gives nothing");
  // The benchmark's scale follows ECI: a better Terminal-Bench score is a higher prior.
  const order = ["example-small-3", "example-medium-3", "example-large-3", "claude-opus-9"].map((m) => of(m, "Terminal-Bench")?.mean ?? 0);
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
  );

  const facts = factsTable.all(db);
  const opus = facts.filter((f) => f.model === "claude-opus-9");
  assert.deepEqual(
    opus.map((f) => f.source),
    ["models.dev", "openrouter"],
  );
  const md = opus.find((f) => f.source === "models.dev")?.facts;
  assert.equal(md?.name, "Claude Opus 9", "the maker's own entry, not a reseller's");
  assert.equal(md?.family, "claude-opus");
  assert.deepEqual(opus.find((f) => f.source === "openrouter")?.facts.price, { input: 5, output: 25 }, "per million tokens");
  assert.ok(
    facts.some((f) => f.model === "example-coder-1" && f.source === "openrouter"),
    "a router's :free variant is the same model",
  );

  sim.advance("25h");
  const again = await refreshSources(db, recorded([OPENROUTER_URL]));
  assert.match(String(again.find((g) => g.id === "openrouter")?.error), /503/);
  assert.equal(factsTable.all(db).filter((f) => f.source === "openrouter").length, 2, "its last rows stay");
  const s = sources.get(db, "openrouter");
  assert.ok(s?.error && s.fetched_at !== null && s.tried_at > s.fetched_at);
});

/** Records a graded outcome of profiled work on `route`, as the fit job would have. */
function outcome(s: Sim, ticket: string, route: string, kind: string, difficulty: number, pass: boolean) {
  const now = nowMs();
  profiles.insert(s.db, { ticket, kind, difficulty, size: null, scorer: "rubric-1", source: "filed", by: "agent:lead", at: now });
  outcomes.put(s.db, {
    ticket,
    label: LABEL,
    parts: {},
    facts: {},
    grade: pass ? 1 : 0,
    pass: pass ? 1 : 0,
    pending: 0,
    route,
    runs: 1,
    minutes: 10,
    ended_at: now,
    seen_at: now,
    graded_at: now,
  });
}

test("when how work is graded changes, abilities are learned again once all of history is graded the new way", () => {
  sim = new Sim({ start: "2026-12-16T03:00:00Z" });
  const s = sim;
  const done = createTicket(s.db, "agent:lead", { title: "Done before", repo: "clone" }).id;
  s.work(done);
  setStatus(s.db, "agent:lead", done, "done");
  refit(s.db, s.c.cfg);
  assert.equal(fitDue(s.db), false, "a fit from the grades as they are is good for a day");
  s.db.prepare("UPDATE fit_fits SET label = 'outcome-0'").run();
  assert.equal(fitDue(s.db), false, "not on part of history");
  gradeDue(s.db);
  assert.equal(fitDue(s.db), true);
});

test("priors join configurations by canonical id: a role's configuration with no runs starts from its model's prior, an unknown model gets none", async () => {
  sim = new Sim({ start: "2026-12-16T03:00:00Z", routes: { coder: [OPUS, MYSTERY] } });
  await refreshSources(sim.db, recorded());
  const f = refit(sim.db, sim.c.cfg);
  const at = (route: string, kind: string) => f.abilities.find((a) => a.route === route && a.kind === kind);
  const opus = at(OPUS, "code");
  assert.ok(opus, "a configuration in a role's list is reported before it runs");
  assert.equal(opus.model, "claude-opus-9", "opus is its family's newest");
  assert.equal(opus.runs, 0);
  assert.deepEqual(opus.prior?.sources, ["epoch"]);
  assert.ok(opus.ability > 65, `its prior lifts it above the default (${opus.ability})`);
  assert.ok(opus.horizon > 60, `and METR's horizon (${opus.horizon})`);
  const mystery = at(MYSTERY, "code");
  assert.ok(mystery);
  assert.equal(mystery.prior, null, "no source names it: dropped, never guessed");
  assert.equal(mystery.ability, 50);
  assert.equal(f.fit.shift, null, "no runs here yet: priors uncalibrated");
  assert.equal(opus.prior?.weight, 2.5, "and counting half");
});

test("Radar's own runs calibrate the priors: a shift once two models have enough runs, and priors then count in full", () => {
  sim = new Sim({ start: "2026-12-16T03:00:00Z", routes: { coder: ["pi/conn/model-c"] } });
  const now = nowMs();
  const prior = (model: string) => ({
    source: "epoch",
    benchmark: "Epoch Capabilities Index",
    model,
    kind: "*",
    axis: "ability" as const,
    score: 165,
    mean: 70,
    weight: 4,
    flags: [],
    measured_at: now,
    fetched_at: now,
  });
  priorsTable.replace(sim.db, "epoch", ["model-a", "model-b", "model-c"].map(prior));
  // Both models the sources rate 70 do work here as a 50 would: they pass at difficulty 40 and fail at 60.
  for (const m of ["model-a", "model-b"])
    for (let i = 0; i < 30; i++) outcome(sim, `${m}-${i}`, `pi/conn/${m}`, "code", i % 2 ? 60 : 40, i % 2 === 0);
  const f = refit(sim.db, sim.c.cfg);
  assert.ok(f.fit.shift !== null && f.fit.shift < -10, `the shift: ${f.fit.shift}`);
  const c = f.abilities.find((a) => a.route === "pi/conn/model-c" && a.kind === "code");
  assert.ok(c, "the configuration with no runs");
  assert.ok(Math.abs(c.ability - (70 + (f.fit.shift ?? 0))) < 1, `starts from its prior, shifted: ${c.ability}`);
  assert.equal(c.prior?.weight, 4, "calibrated priors count in full");
});

test("the conductor's job refits daily without the network, reads the sources once a day when it has a fetch, and a ceiling that moves is news", async () => {
  sim = new Sim({ start: "2026-12-16T03:00:00Z", routes: { coder: [OPUS] } });
  const s = sim;
  await runJobs(s.c);
  assert.equal(sources.all(s.db).length, 0, "no fetch given: no source is read");
  assert.ok(latestFit(s.db), "the first pass fits");
  const firstFit = latestFit(s.db)?.fit.id;
  s.advance("6m");
  await runJobs(s.c);
  assert.equal(latestFit(s.db)?.fit.id, firstFit, "not again within the day");

  const get = recorded();
  s.c.fetch = get;
  s.advance("6m");
  await runJobs(s.c);
  for (let i = 0; i < 50 && sources.all(s.db).length < 3; i++) await new Promise((r) => setImmediate(r));
  assert.equal(sources.all(s.db).length, 3, "the read runs beside the loop and lands");
  assert.equal(get.asked.length, 3);
  s.advance("6m");
  await runJobs(s.c);
  assert.ok((latestFit(s.db)?.fit.id ?? 0) > (firstFit ?? 0), "a source read since the fit makes it due");
  s.advance("6m");
  await runJobs(s.c);
  assert.equal(get.asked.length, 3, "sources are read once a day");

  // Opus fails much of its code work here, so its ceiling falls well below its prior.
  for (let i = 0; i < 40; i++) outcome(s, `T-${i}`, OPUS, "code", 30 + (i % 5) * 5, i % 4 === 0);
  const before = leadEvents(s.db, 0).last;
  s.advance("25h");
  await runJobs(s.c);
  for (let i = 0; i < 50 && get.asked.length < 6; i++) await new Promise((r) => setImmediate(r));
  const moved = (s.db.prepare("SELECT payload FROM events WHERE kind = 'fit_ceiling_moved'").all() as { payload: string }[]).map(
    (r) => JSON.parse(r.payload) as { moves: { route: string; kind: string; from: number; to: number }[] },
  );
  assert.equal(moved.length, 1);
  const m = moved[0]?.moves.find((x) => x.route === OPUS && x.kind === "code");
  assert.ok(m && m.from - m.to >= 10, `opus's code ceiling fell ${m?.from} → ${m?.to}`);
  const news = leadEvents(s.db, before).items.map((x) => x.text);
  assert.ok(
    news.some((t) => t.includes("moved 1 configuration ceiling(s)") || /moved \d+ configuration ceiling/.test(t)),
    news.join("\n"),
  );
});

/** Runs a radar command in the sim's context and returns what it printed. */
async function radar(s: Sim, words: string[]): Promise<{ code: number; text: string }> {
  const args = parse(words);
  const found = resolve(commands(), args.pos);
  assert.ok(found, `radar ${words.join(" ")} is a command`);
  const write = process.stdout.write;
  let text = "";
  process.stdout.write = ((chunk: string) => {
    text += chunk;
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await runIn(
      found.command,
      { db: s.db, home: s.w.home, cfg: s.c.cfg, log: s.c.log, actor: "agent:lead" },
      { ...args, pos: found.pos },
    );
    return { code, text };
  } finally {
    process.stdout.write = write;
  }
}

test("radar fit abilities shows each configuration's ceiling and horizon with where they came from; radar fit compare judges choosing by them", async () => {
  sim = new Sim({ start: "2026-12-16T03:00:00Z", routes: { coder: [OPUS, "claude/subscription/sonnet"] } });
  await refreshSources(sim.db, recorded());
  const SONNET = "claude/subscription/sonnet";
  for (let i = 0; i < 12; i++) {
    const route = i % 2 ? SONNET : OPUS;
    outcome(sim, `T-${i}`, route, "code", 40, route === OPUS);
    event(sim.db, "conductor", "route_chosen", `T-${i}`, {
      role: "coder",
      stage: null,
      from: "routes.coder",
      candidates: [{ route: OPUS }, { route: SONNET }],
      route,
      p: 0.5,
      by: "evals",
    });
  }
  const shown = await radar(sim, ["fit", "abilities", "--kind", "code", "--refit"]);
  assert.equal(shown.code, 0);
  assert.match(shown.text, /claude\/subscription\/opus@high\s+ceiling\s+\d+ ±\d+\s+\(p20\s+\d+\)\s+horizon/);
  assert.match(shown.text, /prior: Epoch AI; 6 runs here/);
  assert.match(shown.text, /Advisory/);

  const logged = loggedDecisions(sim.db, 0);
  assert.equal(logged.length, 12);
  const cmp = await radar(sim, ["fit", "compare", "--json"]);
  const e = JSON.parse(cmp.text) as { estimate: number; logged: number; matched: number };
  assert.equal(e.logged, 0.5);
  assert.equal(e.estimate, 1, "choosing by the fit picks opus, which passed every time");
  assert.equal(e.matched, 6);
  const pref = JSON.parse((await radar(sim, ["fit", "compare", "--prefer", SONNET, "--json"])).text) as { estimate: number };
  assert.equal(pref.estimate, 0);

  const pri = await radar(sim, ["fit", "priors"]);
  assert.match(pri.text, /Epoch AI \(priors\): read .*CC BY 4\.0/);
  const one = await radar(sim, ["fit", "priors", "--model", "opus"]);
  assert.match(one.text, /opus \(claude-opus-9\):/);
  assert.match(one.text, /Terminal-Bench \(epoch\): ability at code/);
  const none = await radar(sim, ["fit", "priors", "--model", "acme/mystery-model"]);
  assert.match(none.text, /No source names acme\/mystery-model/);
});
