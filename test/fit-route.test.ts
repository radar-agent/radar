// Choosing by fit, step 3 of docs/plans/matching.md: route advisors as a chain; the fit advisor's floors (on the
// cautious end, p20), expected cost and the share every cleared configuration keeps; shadow, which logs and changes
// nothing; a role's pinned effort; tickets with no profile left alone; the fit-floor invariant; and a replay through the
// conductor where fit, on, sends easy work to the cheap configuration and hard work to the strong one.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parse } from "../src/cli/args.ts";
import { resolve, runIn } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { MODULES } from "../src/cli/modules.ts";
import { event } from "../src/data/db.ts";
import * as usage from "../src/data/tables/usage.ts";
import { refit } from "../src/fit/abilities.ts";
import * as outcomes from "../src/fit/data/fit-outcomes.ts";
import * as profiles from "../src/fit/data/fit-profiles.ts";
import { LABEL } from "../src/fit/outcome.ts";
import { type Candidate, chance, choose, forgetLedger, MIN_SHARE } from "../src/fit/route.ts";
import { routingMode } from "../src/fit/settings.ts";
import { advise, parseRoute, ROUTE_ADVISORS, type RouteQuestion, routeText } from "../src/harness/routes.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { loadModules, type Module } from "../src/lib/modules.ts";
import { nowMs } from "../src/lib/time.ts";
import { decide } from "../src/policy/policy.ts";
import { type Ctx, perform, type Record_ } from "../src/resources/registry.ts";
import { loadRole } from "../src/roles/roles.ts";
import { blockersOf, patchTicket, setStatus } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const OPUS = "claude/subscription/opus";
const SONNET = "claude/subscription/sonnet";
const HAIKU = "claude/subscription/haiku";
const LEAD = "agent:lead";
const PERSON = "human:me";

let sim: Sim | null = null;
const draw = chance.draw;
/** A seeded generator, so the chooser's draws are the same every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
beforeEach(() => {
  chance.draw = seeded(7);
});
afterEach(() => {
  chance.draw = draw;
  sim?.close();
  sim = null;
  loadModules(MODULES);
});

const ctx = (s: Sim, actor = LEAD): Ctx => ({ db: s.db, home: s.w.home, cfg: s.c.cfg, log: s.c.log, actor });
const file = (s: Sim, input: Record_) =>
  String((perform(ctx(s), "ticket", "create", { input: { repo: "clone", ...input } }) as Record_).id);
/** Runs a radar command in the sim's context and returns what it printed. */
async function radar(s: Sim, words: string[], actor = LEAD): Promise<{ code: number; text: string }> {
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
    const code = await runIn(found.command, ctx(s, actor), { ...args, pos: found.pos });
    return { code, text };
  } catch (e) {
    return { code: 2, text: (e as Error).message };
  } finally {
    process.stdout.write = write;
  }
}

/** A graded outcome of past work: the history abilities are learned from. */
function outcome(s: Sim, ticket: string, route: string, difficulty: number, pass: boolean) {
  const now = nowMs();
  profiles.insert(s.db, { ticket, kind: "code", difficulty, size: null, scorer: "rubric-1", source: "filed", by: LEAD, at: now });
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
/** Past runs' cost in the usage log: `n` ticket runs on a configuration at `usd` each. */
function spent(s: Sim, route: string, usd: number, n = 5) {
  const r = parseRoute(route);
  for (let i = 0; i < n; i++)
    usage.insert(s.db, {
      at: nowMs(),
      harness: r.harness,
      role: "coder",
      ticket: `PAST-${route}-${i}`,
      model: r.model,
      input: 1000,
      output: 100,
      cache_read: 0,
      cache_write: 0,
      cost_usd: usd,
      config: routeText({ ...r, effort: null }),
      connection: `${r.harness}/${r.connection}`,
      effort: r.effort ?? null,
    });
  forgetLedger(s.db);
}
/** History where `cheap` does easy code (difficulty 20) and fails hard code (60), and `strong` does both; then a fit. */
function learned(s: Sim, cheap: string, strong: string) {
  for (let i = 0; i < 40; i++) {
    outcome(s, `H-${cheap}-${i}`, cheap, i % 2 ? 60 : 20, i % 2 === 0);
    outcome(s, `H-${strong}-${i}`, strong, i % 2 ? 60 : 20, true);
  }
  spent(s, cheap, 0.2);
  spent(s, strong, 1);
  refit(s.db, s.c.cfg);
}
const EASY = { title: "Rename the retry setting", kind: "code", facets: "coupling=0,openness=0,novelty=0,checkability=5,movement=0" };
const HARD = { title: "Move sessions across services", kind: "code", facets: "coupling=4,openness=3,novelty=3,checkability=3,movement=1" };
const routeOf = (s: Sim, id: string) =>
  (s.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC").get(id) as { route: string } | undefined)?.route;
type Chosen = {
  route: string;
  p: number | null;
  by: string | null;
  advisors?: { by: string; changed: boolean; p?: number; log?: Record<string, unknown> & { pick: string; mode: string; p: number } }[];
};
const chosen = (s: Sim, id: string): Chosen[] =>
  (s.db.prepare("SELECT payload FROM events WHERE kind = 'route_chosen' AND ticket = ? ORDER BY seq").all(id) as { payload: string }[]).map(
    (r) => JSON.parse(r.payload) as Chosen,
  );

// ------------------------------------------------------------------------------------------------- the chain (core)

/** A module adding one advisor. */
const advisorModule = (
  id: string,
  order: number,
  advise: (q: RouteQuestion) => ReturnType<Parameters<typeof ROUTE_ADVISORS.add>[0]["advise"]>,
): Module => ({
  id: `advisor-${id}`,
  doc: "a test advisor",
  register: () => ROUTE_ADVISORS.add({ id, order, advise }),
});
const seen: RouteQuestion[] = [];
/** Drops Sonnet, estimates both, and drew at even odds. */
const filters = advisorModule("filters", 10, (q) => {
  seen.push(q);
  return {
    routes: q.routes.filter((r) => routeText(r) !== SONNET),
    note: "no sonnet",
    p: 0.5,
    estimates: { [OPUS]: 0.9, [HAIKU]: 0.7 },
  };
});
/** Puts the last first, drew at even odds; and tries to add Sonnet back on work labelled `sonnet`. */
const reorders = advisorModule("reorders", 20, (q) => {
  seen.push(q);
  const routes = [...q.routes].reverse();
  return { routes: q.ticket.labels.includes("sonnet") ? [parseRoute(SONNET), ...routes] : routes, note: "last first", p: 0.5 };
});

test("advisors run as a chain in their order, each given the last one's list, estimates and chance; none adds back what one dropped", () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const q = (labels: string[] = []): RouteQuestion => ({
    db: sim?.db as Sim["db"],
    cfg: sim?.c.cfg as Sim["c"]["cfg"],
    role: "coder",
    ticket: { id: "T-1", title: "x", labels, repo: null },
    routes: [OPUS, SONNET, HAIKU].map(parseRoute),
  });
  loadModules([...MODULES.filter((m) => m.id !== "fit"), reorders, filters]);
  seen.length = 0;
  const got = advise(q());
  assert.deepEqual(got.routes.map(routeText), [HAIKU, OPUS], "filtered, then reordered: the order given, not the order loaded");
  assert.deepEqual(
    seen.map((x) => x.routes.map(routeText)),
    [
      [OPUS, SONNET, HAIKU],
      [OPUS, HAIKU],
    ],
  );
  assert.deepEqual(seen[1]?.estimates, { [OPUS]: 0.9, [HAIKU]: 0.7 }, "the second is given the first's estimates");
  assert.equal(seen[1]?.p, 0.5, "and the chance so far");
  assert.deepEqual(seen[1]?.listed?.map(routeText), [OPUS, SONNET, HAIKU], "and the list as it reached the chain");
  assert.equal(got.p, 0.25, "the chance of the list: each step's draw");
  assert.deepEqual(
    got.steps.map((s) => [s.by, s.changed]),
    [
      ["filters", true],
      ["reorders", true],
    ],
  );
  assert.equal(got.advice?.by, "reorders", "the last that acted");

  const back = advise(q(["sonnet"]));
  assert.deepEqual(back.routes.map(routeText), [OPUS, HAIKU], "an answer adding back what an earlier one dropped is passed over whole");
  assert.equal(back.p, 0.5);

  // Either module alone still works: removing one leaves the other's advice as it was.
  loadModules([...MODULES.filter((m) => m.id !== "fit"), filters]);
  assert.deepEqual(advise(q()).routes.map(routeText), [OPUS, HAIKU]);
  loadModules([...MODULES.filter((m) => m.id !== "fit"), reorders]);
  assert.deepEqual(advise(q()).routes.map(routeText), [HAIKU, SONNET, OPUS]);
});

// ------------------------------------------------------------------------------------------------- the chooser

/** A configuration of this ability (on the difficulty scale), certainty and run cost; horizon out of the way. */
const cand = (route: string, ability: number, sd: number, cost: number): Candidate => ({
  route,
  ability,
  sd,
  horizon: 100,
  horizonSd: 1,
  cost,
});

test("the floor is cleared at the cautious end: a configuration likely on average but unsure is passed over", () => {
  const unsure = cand("pi/x/unsure", 60, 25, 0.1);
  const steady = cand("pi/x/steady", 50, 2, 0.5);
  const c = choose([unsure, steady], { difficulty: 35, size: null }, { floor: 0.6, failureCost: 3 });
  const [u, s] = c.candidates;
  assert.ok(u && s);
  assert.ok(u.fit > s.fit, `the unsure one is likelier on average (${u.fit.toFixed(2)} vs ${s.fit.toFixed(2)})`);
  assert.ok(u.p20 < 0.6 && !u.cleared, `but its p20 ${u.p20.toFixed(2)} is below the floor`);
  assert.ok(s.p20 >= 0.6 && s.cleared);
  assert.equal(c.pick, "pi/x/steady");
  assert.equal(c.p, 1, "the only one that cleared");
  assert.equal(u.share, 0);
});

test("expected cost: the cheaper of two that clear when misses are cheap, the dearer when they're costly", () => {
  const cheap = cand("pi/x/cheap", 45, 1, 0.1);
  const dear = cand("pi/x/dear", 70, 1, 1);
  const work = { difficulty: 30, size: null };
  const cheapMiss = choose([cheap, dear], work, { floor: 0.6, failureCost: 0.5 });
  assert.ok(cheapMiss.candidates.every((c) => c.cleared));
  assert.equal(cheapMiss.pick, "pi/x/cheap");
  assert.ok((cheapMiss.candidates[0]?.share ?? 0) > 0.9);
  const costlyMiss = choose([cheap, dear], work, { floor: 0.6, failureCost: 50 });
  assert.equal(costlyMiss.pick, "pi/x/dear");
  assert.ok((costlyMiss.candidates[1]?.share ?? 0) > 0.9);
});

test("every configuration that cleared keeps a share of the choice, and the pick's chance is its share", () => {
  const a = cand("pi/x/a", 70, 1, 0.1);
  const b = cand("pi/x/b", 70, 1, 0.5);
  const c = cand("pi/x/c", 70, 1, 2);
  const got = choose([a, b, c], { difficulty: 30, size: null }, { floor: 0.6, failureCost: 1 });
  for (const j of got.candidates) assert.ok(j.share >= MIN_SHARE - 1e-9, `${j.route} keeps ${j.share}`);
  assert.ok(Math.abs(got.candidates.reduce((s, j) => s + j.share, 0) - 1) < 1e-9);
  assert.equal(got.p, got.candidates.find((j) => j.route === got.pick)?.share);
  const picked = new Set<string>();
  for (let i = 0; i < 300; i++)
    picked.add(choose([a, b, c], { difficulty: 30, size: null }, { floor: 0.6, failureCost: 1, draws: 50 }).pick);
  assert.deepEqual([...picked].sort(), ["pi/x/a", "pi/x/b", "pi/x/c"], "even the dearest is picked sometimes");
});

// ------------------------------------------------------------------------------------------------- through the conductor

test("shadow, the default, logs what fit would pick and never changes the pick", async () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z", routes: { coder: [SONNET, OPUS] } });
  learned(sim, SONNET, OPUS);
  assert.equal(routingMode(sim.db), "shadow");
  const hard = file(sim, HARD);
  assert.deepEqual(await sim.tick(), [hard]);
  assert.equal(routeOf(sim, hard), SONNET, "the role's list chose");
  const [c] = chosen(sim, hard);
  assert.ok(c);
  assert.equal(c.route, SONNET);
  assert.equal(c.p, 1, "nothing was drawn for the run");
  assert.equal(c.by, null, "no advisor acted on it");
  const fit = c.advisors?.find((a) => a.by === "fit");
  assert.ok(fit?.log, "fit's choice is on the decision");
  assert.equal(fit.changed, false);
  assert.equal(fit.log.mode, "shadow");
  assert.equal(fit.log.pick, OPUS, "it would have run the strong one");
  const why = await radar(sim, ["fit", "why", hard]);
  assert.match(why.text, /Fit \(shadow\): code, difficulty \d+/);
  assert.match(why.text, /In shadow, the role's list chose claude\/subscription\/sonnet; fit would have run claude\/subscription\/opus/);

  // Its work failed, as fit expected: compare judges fit's way on the decisions it logged.
  outcomes.put(sim.db, {
    ticket: hard,
    label: LABEL,
    parts: {},
    facts: {},
    grade: 0,
    pass: 0,
    pending: 0,
    route: SONNET,
    runs: 1,
    minutes: 10,
    ended_at: nowMs(),
    seen_at: nowMs(),
    graded_at: nowMs(),
  });
  const cmp = JSON.parse((await radar(sim, ["fit", "compare", "--json"])).text) as {
    shadow: { decisions: number; differ: number; logged: number };
  };
  assert.deepEqual([cmp.shadow.decisions, cmp.shadow.differ, cmp.shadow.logged], [1, 1, 0]);
});

test("on, fit sends easy work to the cheap configuration and hard work to the strong one; the chance of each pick is logged", async () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z", routes: { coder: [OPUS, SONNET] } });
  learned(sim, SONNET, OPUS);
  assert.notEqual((await radar(sim, ["fit", "routing", "on"])).code, 0, "the lead can't turn it on");
  assert.equal(routingMode(sim.db), "shadow");
  assert.equal((await radar(sim, ["fit", "routing", "on"], PERSON)).code, 0);
  const easy = file(sim, EASY);
  const hard = file(sim, HARD);
  assert.deepEqual((await sim.tick()).sort(), [easy, hard].sort());
  assert.equal(routeOf(sim, easy), SONNET, "easy work: the cheap one, though the list puts the strong one first");
  assert.equal(routeOf(sim, hard), OPUS, "hard work: the strong one");
  const [e] = chosen(sim, easy);
  const fit = e?.advisors?.find((a) => a.by === "fit");
  assert.ok(e && fit?.log);
  assert.equal(fit.changed, true);
  assert.equal(e.by, "fit");
  assert.ok(e.p !== null && e.p < 1 && e.p >= MIN_SHARE, `the pick's chance is logged: ${e.p}`);
  assert.equal(e.p, fit.log.p);
  const routed = (
    sim.db.prepare("SELECT payload FROM events WHERE kind = 'route_advised' AND ticket = ?").all(easy) as { payload: string }[]
  ).map((r) => JSON.parse(r.payload) as { by: string });
  assert.deepEqual(
    routed.map((r) => r.by),
    ["fit"],
  );
  const why = await radar(sim, ["fit", "why", easy]);
  assert.match(why.text, /Fit \(on\)/);
  assert.match(why.text, /Fit's pick: claude\/subscription\/sonnet \(chance [\d.]+\); runner-up claude\/subscription\/opus/);
  assert.match(why.text, /In shadow, claude\/subscription\/opus would have run/);
  sim.advance("20m");
  assert.deepEqual(
    sim.violations().filter((v) => v.invariant === "fit-floor"),
    [],
  );
});

test("on, a ticket with no profile runs as its role's list says, and fit leaves no trace on its decision", async () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z", routes: { coder: [OPUS, SONNET] } });
  learned(sim, SONNET, OPUS);
  await radar(sim, ["fit", "routing", "on"], PERSON);
  const plain = sim.ticket("Retry on 503");
  assert.deepEqual(await sim.tick(), [plain.id]);
  assert.equal(routeOf(sim, plain.id), OPUS);
  const [c] = chosen(sim, plain.id);
  assert.deepEqual(c?.advisors, undefined);
  assert.equal(c?.p, 1);
});

test("on, when nothing clears the floor the work isn't sent to a worker: it's reduced first, the lead hears of it, and run as it is it's marked no-fit", async () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z", routes: { coder: [SONNET] } });
  learned(sim, SONNET, OPUS);
  await radar(sim, ["fit", "routing", "on"], PERSON);
  const before = leadEvents(sim.db, 0).last;
  const hard = file(sim, HARD);
  assert.deepEqual(await sim.tick(), [], "nothing clears it: held, not started (src/fit/reduce.ts)");
  assert.ok(sim.db.prepare("SELECT 1 FROM events WHERE kind = 'fit_reduced' AND ticket = ?").get(hard), "a plan is filed to reduce it");
  const news = leadEvents(sim.db, before).items.map((x) => x.text);
  assert.ok(
    news.some((t) => t.includes(`nothing its role may use clears ${hard}`)),
    news.join("\n"),
  );
  // The person cancels its plan; with the tree's budget spent the stop rules end it, and the person chooses to run it
  // as it is: it runs on the likeliest, marked no-fit.
  assert.equal((await radar(sim, ["fit", "limits", "--tickets", "2"], PERSON)).code, 0);
  for (const b of blockersOf(sim.db, hard)) setStatus(sim.db, PERSON, b.id, "cancelled");
  assert.deepEqual(await sim.tick(), [], "nothing more starts: its research waits too");
  assert.equal(sim.get(hard).status, "backlog", "stopped: waiting on the person's answer");
  assert.equal((await radar(sim, ["fit", "run", hard, "--why", "worth one try"], "agent:worker-x")).code, 2, "not another agent's call");
  assert.equal((await radar(sim, ["fit", "run", hard, "--why", "worth one try"], PERSON)).code, 0);
  assert.deepEqual(await sim.tick(), [hard]);
  assert.equal(routeOf(sim, hard), SONNET);
  const fit = chosen(sim, hard)[0]?.advisors?.find((a) => a.by === "fit");
  assert.equal(fit?.log?.noFit, true);
  sim.advance("20m");
  assert.deepEqual(
    sim.violations().filter((v) => v.invariant.startsWith("fit-")),
    [],
    "no-fit isn't a break when the person chose to run it",
  );
});

test("a role that pins its effort runs at it, whatever fit would choose", async () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z", routes: { coder: [OPUS], steady: [OPUS] } });
  const coder = readFileSync(join(import.meta.dirname, "..", "defaults", "roles", "coder.md"), "utf8");
  mkdirSync(sim.w.home.roles, { recursive: true });
  writeFileSync(join(sim.w.home.roles, "steady.md"), coder.replace("tier: frontier\n", "tier: frontier\neffort: high\n"));
  // Medium effort does this work as well as the configuration with effort left open, for a third of the cost.
  for (let i = 0; i < 30; i++) {
    outcome(sim, `M-${i}`, `${OPUS}@medium`, 20 + (i % 3) * 10, true);
    outcome(sim, `O-${i}`, OPUS, 20 + (i % 3) * 10, true);
  }
  spent(sim, `${OPUS}@medium`, 0.3);
  spent(sim, `${OPUS}@high`, 1);
  refit(sim.db, sim.c.cfg);
  await radar(sim, ["fit", "routing", "on"], PERSON);
  const open = file(sim, EASY);
  const pinned = file(sim, EASY);
  patchTicket(sim.db, PERSON, pinned, { role: "steady" });
  assert.deepEqual((await sim.tick()).sort(), [open, pinned].sort());
  assert.equal(routeOf(sim, open), `${OPUS}@medium`, "with effort left open, fit chooses it as part of the configuration");
  assert.equal(routeOf(sim, pinned), `${OPUS}@high`, "the role's pin wins");
});

test("the fit-floor invariant: while fit chooses, no run below its floor unless nothing cleared it or it's an experiment's arm", () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const s = sim;
  const log = (o: { route: string; noFit?: boolean; tag?: boolean; mode?: string }) => ({
    role: "coder",
    stage: "build",
    from: "routes.coder",
    candidates: [{ route: OPUS }, { route: SONNET }],
    route: o.route,
    p: 0.9,
    by: "fit",
    advisors: [
      {
        by: "fit",
        note: "fit",
        changed: true,
        log: {
          mode: o.mode ?? "on",
          floor: 0.6,
          noFit: o.noFit ?? false,
          pick: OPUS,
          candidates: [
            { route: OPUS, fit: 0.95, p20: 0.9, cleared: true },
            { route: SONNET, fit: 0.4, p20: 0.2, cleared: false },
          ],
        },
      },
      ...(o.tag ? [{ by: "evals", note: "exp-1", changed: true, tag: { experiment: "exp-1", arm: "challenger" } }] : []),
    ],
  });
  event(s.db, "conductor", "route_chosen", "T-1", log({ route: OPUS }));
  event(s.db, "conductor", "route_chosen", "T-2", log({ route: SONNET }));
  event(s.db, "conductor", "route_chosen", "T-3", log({ route: SONNET, noFit: true }));
  event(s.db, "conductor", "route_chosen", "T-4", log({ route: SONNET, tag: true }));
  event(s.db, "conductor", "route_chosen", "T-5", log({ route: SONNET, mode: "shadow" }));
  assert.deepEqual(
    s
      .violations()
      .filter((v) => v.invariant === "fit-floor")
      .map((v) => v.what),
    [`T-2 started on ${SONNET}, whose p20 chance 0.2 is below its 0.6 floor, while ${OPUS} cleared it`],
  );
});

test("the routing setting and the floors are the person's: an agent is refused in code and by the permission rule", async () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const s = sim;
  const ask = (role: string, command: string) =>
    decide({ tool: "bash", name: "Bash", input: { command }, cwd: s.w.home.root }, loadRole(s.w.home, role), s.w.home).allow;
  for (const cmd of ["radar fit routing on", "radar --json fit routing off", "radar fit floor standard strong 0.5"])
    for (const role of ["lead", "coder"]) assert.equal(ask(role, cmd), false, `${role}: ${cmd}`);
  assert.equal(ask("lead", "radar fit routing"), true, "reading it is anyone's");
  assert.equal(ask("lead", "radar fit why ENG-1"), true);
  assert.notEqual((await radar(s, ["fit", "floor", "standard", "strong", "0.5"])).code, 0);
  assert.equal((await radar(s, ["fit", "floor", "standard", "strong", "0.5"], PERSON)).code, 0);
  assert.equal((await radar(s, ["fit", "floor", "standard", "strong", "0.2"], PERSON)).code, 2, "a floor is 0.5 to 0.99");
  assert.match((await radar(s, ["fit", "routing"])).text, /standard\s+0\.5\s+0\.75/);
});
