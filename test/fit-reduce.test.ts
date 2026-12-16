// Reduce and split, step 4 of docs/plans/matching.md: work no configuration clears is never sent straight to a worker
// while routing is on. Why nothing fits (difficulty, size, both); each stop rule in code (depth, progress or stop,
// escalate before going deeper, one budget per tree, beyond every model, research again when the plan has no test);
// discoveries going up; shadow saying what it would do; the fit-no-fit-held invariant; and two replays through the
// conductor: a too-hard ticket reduced, rescored and routed to a configuration that clears it, and a too-big ticket
// split into chunks that run side by side where their files are disjoint, closed only after an integration check.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { parse } from "../src/cli/args.ts";
import { resolve, runIn } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { MODULES } from "../src/cli/modules.ts";
import { runJobs } from "../src/conductor/jobs.ts";
import { escalate, movesUp } from "../src/conductor/small.ts";
import { event } from "../src/data/db.ts";
import { refit } from "../src/fit/abilities.ts";
import * as outcomes from "../src/fit/data/fit-outcomes.ts";
import * as profiles from "../src/fit/data/fit-profiles.ts";
import * as tree from "../src/fit/data/fit-tree.ts";
import { LABEL } from "../src/fit/outcome.ts";
import { decide, MAX_REDUCES, overlaps, type Reach, type TreeState, whyNoFit } from "../src/fit/reduce.ts";
import { chance, forgetLedger } from "../src/fit/route.ts";
import { DEFAULT_LIMITS, limits } from "../src/fit/settings.ts";
import { answerAsk, listAsks } from "../src/inbox/asks.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { loadModules } from "../src/lib/modules.ts";
import { nowMs } from "../src/lib/time.ts";
import { decide as policy } from "../src/policy/policy.ts";
import { type Ctx, perform, type Record_ } from "../src/resources/registry.ts";
import { loadRole } from "../src/roles/roles.ts";
import { finish } from "../src/tasks/finish.ts";
import { blockersOf, getTicket, setStatus } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const OPUS = "claude/subscription/opus";
const SONNET = "claude/subscription/sonnet";
const LEAD = "agent:lead";
const PERSON = "human:me";

let sim: Sim | null = null;
const draw = chance.draw;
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
  chance.draw = seeded(11);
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

/** A graded outcome of past work: the history abilities and horizons are learned from. */
function outcome(s: Sim, ticket: string, route: string, difficulty: number, size: number | null, pass: boolean) {
  const now = nowMs();
  profiles.insert(s.db, { ticket, kind: "code", difficulty, size, scorer: "rubric-1", source: "filed", by: LEAD, at: now });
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
/** History where Sonnet does easy code (difficulty 20) and fails middling code (60); Opus does 30 and fails 70; both
 *  do work of size 40 and fail work of size 80. Then a fit. */
function learned(s: Sim) {
  for (let i = 0; i < 40; i++) {
    outcome(s, `H-s-${i}`, SONNET, i % 2 ? 60 : 20, null, i % 2 === 0);
    outcome(s, `H-o-${i}`, OPUS, i % 2 ? 70 : 30, null, i % 2 === 0);
    outcome(s, `Z-s-${i}`, SONNET, 15, i % 2 ? 80 : 40, i % 2 === 0);
    outcome(s, `Z-o-${i}`, OPUS, 15, i % 2 ? 80 : 40, i % 2 === 0);
  }
  forgetLedger(s.db);
  refit(s.db, s.c.cfg);
}
/** Too hard: difficulty 61 with much still open (openness 5); a plan with a test brings it to 36. */
const HARD = {
  title: "Move sessions across services",
  kind: "code",
  facets: "coupling=3,openness=5,novelty=3,checkability=1,movement=1",
};
/** Too big: easy (difficulty 10) and two days of work (size 99). */
const BIG = {
  title: "Rename the retry settings everywhere",
  kind: "code",
  facets: "coupling=0,openness=0,novelty=0,checkability=5,movement=0",
  size: "16h",
};
const routeOf = (s: Sim, id: string) =>
  (s.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC").get(id) as { route: string } | undefined)?.route;
const noFitOf = (s: Sim, id: string) =>
  (s.db.prepare("SELECT payload FROM events WHERE kind = 'route_chosen' AND ticket = ? ORDER BY seq").all(id) as { payload: string }[]).map(
    (r) =>
      (JSON.parse(r.payload) as { advisors?: { by: string; log?: { noFit: boolean } }[] }).advisors?.find((a) => a.by === "fit")?.log
        ?.noFit,
  );
const wc = (s: Sim) => ({ db: s.db, home: s.w.home, cfg: s.c.cfg, log: s.c.log });
/** The running worker on `id` hands back with `handoff`, to `to`. */
const handBack = (s: Sim, id: string, handoff: string, to: "done" | "review" = "done") =>
  finish(wc(s), `agent:worker-${id}`, id, s.get(id).claim_epoch, to, { handoff });
const on = async (s: Sim) => assert.equal((await radar(s, ["fit", "routing", "on"], PERSON)).code, 0);
const kids = (s: Sim, id: string, part: string) => tree.childrenOf(s.db, id).filter((n) => n.part === part);

// ------------------------------------------------------------------------------------------------- why nothing fits

const reach = (route: string, ceiling: number, horizon: number, fit = 0.3): Reach => ({ route, ceiling, horizon, fit });

test("why nothing fits: above every ceiling, past every horizon of those that clear its difficulty, or both", () => {
  const cands = [reach("a", 30, 50), reach("b", 45, 40)];
  assert.equal(whyNoFit(cands, { difficulty: 60, size: 30 }), "difficulty", "above both ceilings, within reach of size");
  assert.equal(whyNoFit(cands, { difficulty: 40, size: 45 }), "size", "b clears its difficulty, and its horizon is 40");
  assert.equal(
    whyNoFit(cands, { difficulty: 25, size: 45 }),
    "difficulty",
    "a's horizon (50) takes the size: neither is past, so the axis with less room on the likeliest",
  );
  assert.equal(whyNoFit(cands, { difficulty: 60, size: 70 }), "both");
  assert.equal(whyNoFit(cands, { difficulty: 60, size: null }), "difficulty", "no size, no size axis");
});

const state = (o: Partial<TreeState> = {}): TreeState => ({
  axis: "difficulty",
  depth: 0,
  openness: 1,
  reduces: 0,
  plan: null,
  before: null,
  now: { difficulty: 61, size: 59 },
  escalated: false,
  spent: { tickets: 0, tokens: 0 },
  limits: DEFAULT_LIMITS,
  ...o,
});

test("too difficult is reduced, not split: research first when much is open, then a plan", () => {
  assert.deepEqual(
    [decide(state({ openness: 4 }))].map((s) => [s.act, s.act === "reduce" && s.research]),
    [["reduce", true]],
  );
  assert.deepEqual(
    [decide(state({ openness: 1 }))].map((s) => [s.act, s.act === "reduce" && s.research]),
    [["reduce", false]],
  );
  assert.equal(decide(state({ axis: "size" })).act, "split", "too big is split");
  assert.equal(decide(state({ axis: "both" })).act, "reduce", "both: reduce first");
});

test("both: once the plan brings difficulty within reach, what it describes is split", () => {
  const s = decide(
    state({
      axis: "size",
      reduces: 1,
      plan: { test: true, refused: false },
      before: { difficulty: 70, size: 90 },
      now: { difficulty: 40, size: 90 },
    }),
  );
  assert.equal(s.act, "split");
});

test("a plan with no acceptance test isn't split: it's researched again, and after the last round the person is asked", () => {
  const again = decide(state({ reduces: 1, plan: { test: false, refused: false }, before: { difficulty: 61, size: 59 } }));
  assert.equal(again.act, "reduce");
  assert.ok(again.act === "reduce" && again.research, "research again");
  const refused = decide(state({ axis: "size", reduces: 1, plan: { test: false, refused: true } }));
  assert.equal(refused.act, "reduce", "a refused plan, even of work that's too big: research again, not split");
  const last = decide(state({ reduces: MAX_REDUCES, plan: { test: false, refused: false } }));
  assert.deepEqual([last.act, last.act === "stop" && last.rule], ["stop", "untestable"]);
});

test("progress or stop: a plan that didn't lower difficulty ends the recursion", () => {
  const s = decide(
    state({ reduces: 1, plan: { test: true, refused: false }, before: { difficulty: 61, size: 59 }, now: { difficulty: 61, size: 59 } }),
  );
  assert.deepEqual([s.act, s.act === "stop" && s.rule], ["stop", "progress"]);
});

test("beyond every model: still above every ceiling after research and a plan, the person is asked", () => {
  const s = decide(
    state({ reduces: 1, plan: { test: true, refused: false }, before: { difficulty: 70, size: 59 }, now: { difficulty: 55, size: 59 } }),
  );
  assert.deepEqual([s.act, s.act === "stop" && s.rule], ["stop", "beyond"]);
});

test("depth: no reduce or split past the person's limit (default 2, at most 3)", () => {
  assert.equal(DEFAULT_LIMITS.depth, 2);
  assert.equal(decide(state({ depth: 1, axis: "size" })).act, "split");
  const s = decide(state({ depth: 2, axis: "size" }));
  assert.deepEqual([s.act, s.act === "stop" && s.rule], ["stop", "depth"]);
  assert.equal(decide(state({ depth: 2, axis: "size", limits: { ...DEFAULT_LIMITS, depth: 3 } })).act, "split");
});

test("one budget per tree: tickets filed and tokens spent", () => {
  const tickets = decide(state({ openness: 4, spent: { tickets: 11, tokens: 0 } }));
  assert.deepEqual([tickets.act, tickets.act === "stop" && tickets.rule], ["stop", "budget"], "research and a plan need two");
  assert.equal(decide(state({ openness: 1, spent: { tickets: 11, tokens: 0 } })).act, "reduce", "a plan alone fits the last one");
  const tokens = decide(state({ spent: { tickets: 0, tokens: DEFAULT_LIMITS.tokens } }));
  assert.deepEqual([tokens.act, tokens.act === "stop" && tokens.rule], ["stop", "budget"]);
});

test("escalate before going deeper: work that moved up after failing is never split again", () => {
  const s = decide(state({ axis: "size", escalated: true }));
  assert.deepEqual([s.act, s.act === "stop" && s.rule], ["stop", "escalated"]);
});

test("chunks' files overlap by name, by folder or by glob", () => {
  assert.equal(overlaps(["src/a.ts"], ["src/b.ts"]), false);
  assert.equal(overlaps(["src/a.ts", "test/a.test.ts"], ["src/c.ts", "test/a.test.ts"]), true);
  assert.equal(overlaps(["src/flows/"], ["src/flows/engine.ts"]), true);
  assert.equal(overlaps(["src/*.ts"], ["src/a.ts"]), true);
  assert.equal(overlaps(["src/fit/*.ts"], ["src/flows/a.ts"]), false);
});

// ------------------------------------------------------------------------------------------------- through the conductor

const START = "2026-12-16T09:00:00Z";
const ROUTES = { coder: [SONNET, OPUS], planner: [SONNET, OPUS] };
const SPEC =
  "Files: src/sessions.ts, test/sessions.test.ts\nLines: 40\n\nChange: move the session store behind SessionStore and read it from the gateway.\nTest: test/sessions.test.ts asserts a session made on one service is read on another; pnpm test\nOut of scope: the login flow.\nFacts: SessionStore is in src/sessions.ts:12.";
const fitBreaks = (s: Sim) => s.violations().filter((v) => v.invariant.startsWith("fit-"));

test("replay: a too-hard ticket gets research and a plan as blockers, is rescored when the plan lands, then routes to a configuration that clears it", async () => {
  sim = new Sim({ start: START, routes: ROUTES });
  learned(sim);
  await on(sim);
  const before = leadEvents(sim.db, 0).last;
  const hard = file(sim, HARD);
  assert.deepEqual(await sim.tick(), [], "nothing clears it, so it isn't sent to a worker");
  const [research] = kids(sim, hard, "research");
  const [plan] = kids(sim, hard, "plan");
  assert.ok(research && plan, "research and a plan are filed");
  assert.deepEqual(
    blockersOf(sim.db, hard).map((t) => t.id),
    [plan.ticket],
    "the plan blocks it",
  );
  assert.deepEqual(
    blockersOf(sim.db, plan.ticket).map((t) => t.id),
    [research.ticket],
    "the research comes first",
  );
  assert.equal(sim.get(research.ticket).stage, "research");
  assert.equal(sim.get(plan.ticket).stage, "plan");
  assert.match(sim.get(plan.ticket).brief, /acceptance test[\s\S]*Test:/);
  assert.equal(tree.get(sim.db, hard)?.state, "reducing");
  const news = leadEvents(sim.db, before).items.map((x) => x.text);
  assert.ok(
    news.some((t) => t.includes(`nothing its role may use clears ${hard} (difficulty)`)),
    news.join("\n"),
  );

  assert.deepEqual(await sim.tick(), [research.ticket]);
  handBack(
    sim,
    research.ticket,
    "Sessions live in one service's memory; the gateway is the only reader that needs them (src/gateway.ts:40).",
  );
  assert.deepEqual(await sim.tick(), [plan.ticket]);
  assert.equal(
    routeOf(sim, plan.ticket),
    OPUS,
    "the plan runs on the strongest configuration, though the planner's list puts Sonnet first",
  );
  handBack(sim, plan.ticket, SPEC);

  assert.deepEqual(await sim.tick(), [], "the plan landed: it's rescored before it's routed again");
  const prof = profiles.latest(sim.db, hard);
  assert.equal(prof?.source, `plan:${plan.ticket}`);
  assert.equal(prof?.difficulty, 36, "nothing open, and a test that proves it");
  assert.deepEqual(await sim.tick(), [hard]);
  assert.equal(routeOf(sim, hard), OPUS, "now Opus clears it");
  assert.deepEqual(noFitOf(sim, hard), [false]);
  sim.advance("20m");
  assert.deepEqual(fitBreaks(sim), []);
});

const CHUNKS = {
  chunks: [
    {
      title: "Rename it in the retry loop",
      files: ["src/retry.ts", "test/retry.test.ts"],
      size: "20m",
      test: "test/retry.test.ts; pnpm test",
    },
    { title: "Rename it in the config schema", files: ["src/config.ts"], size: "20m", test: "test/config.test.ts; pnpm test" },
    { title: "Rename it in the docs and the retry help", files: ["docs/retry.md", "src/retry.ts"], size: "20m" },
  ],
};

test("replay: a too-big ticket is split into chunks that run side by side where their files are disjoint, and closes only after an integration check", async () => {
  sim = new Sim({ start: START, routes: ROUTES });
  learned(sim);
  await on(sim);
  const big = file(sim, BIG);
  assert.deepEqual(await sim.tick(), [], "past every horizon, so it isn't sent to a worker");
  const [split] = kids(sim, big, "split");
  assert.ok(split, "a split is filed");
  assert.deepEqual(
    blockersOf(sim.db, big).map((t) => t.id),
    [split.ticket],
  );
  assert.deepEqual(kids(sim, big, "plan"), [], "its difficulty is within reach: not reduced");
  assert.deepEqual(await sim.tick(), [split.ticket]);
  assert.equal(routeOf(sim, split.ticket), OPUS);
  handBack(sim, split.ticket, `Three parts, along the files.\n\n\`\`\`json\n${JSON.stringify(CHUNKS)}\n\`\`\``);
  assert.deepEqual(await sim.tick(), [], "nothing to start until the split is read");
  await runJobs(sim.c);

  const chunks = kids(sim, big, "chunk");
  assert.equal(chunks.length, 3);
  const [a, b, c] = chunks.map((n) => n.ticket) as [string, string, string];
  assert.deepEqual(
    blockersOf(sim.db, c).map((t) => t.id),
    [a],
    "the third shares src/retry.ts with the first, so it waits for it",
  );
  assert.deepEqual(blockersOf(sim.db, a), []);
  assert.deepEqual(blockersOf(sim.db, b), []);
  assert.deepEqual(
    blockersOf(sim.db, big)
      .map((t) => t.id)
      .sort(),
    [a, b, c].sort(),
    "the whole waits for its chunks",
  );
  for (const id of [a, b, c]) {
    assert.equal(profiles.latest(sim.db, id)?.size, 43, "each chunk is profiled on its own");
    assert.equal(tree.get(sim.db, id)?.depth, 1);
  }
  assert.match(sim.get(a).brief, /Files: src\/retry\.ts, test\/retry\.test\.ts/);

  assert.deepEqual((await sim.tick()).sort(), [a, b].sort(), "disjoint chunks start side by side");
  handBack(sim, a, "Renamed it in the loop.\nFound: the config key is read as retry_limit in src/config.ts:18, not retries", "review");
  await runJobs(sim.c);
  assert.match(sim.get(c).brief, /## Found by .*\n- the config key is read as retry_limit/, "a sibling not yet started hears of it");
  assert.doesNotMatch(sim.get(b).brief, /Found by/, "one already running isn't re-briefed");
  assert.ok(sim.count("fit_found") === 1);
  setStatus(sim.db, PERSON, a, "done");
  handBack(sim, b, "Renamed it in the schema.", "review");
  setStatus(sim.db, PERSON, b, "done");
  assert.deepEqual(await sim.tick(), [c], "the overlapping chunk runs once the one before it is done");
  handBack(sim, c, "Renamed it in the docs.", "review");
  setStatus(sim.db, PERSON, c, "done");
  assert.equal(sim.get(big).status, "todo", "every chunk is done, but the whole isn't yet");

  await runJobs(sim.c);
  const [check] = kids(sim, big, "check");
  assert.ok(check, "an integration check is filed");
  assert.equal(sim.get(check.ticket).stage, "integration-check");
  assert.deepEqual(
    blockersOf(sim.db, big).map((t) => t.id),
    [check.ticket],
  );
  assert.deepEqual(await sim.tick(), [check.ticket]);
  assert.equal(sim.get(big).status, "todo");
  handBack(sim, check.ticket, "Ran pnpm test on the combined work: green. Read the three parts' commits together.\nResult: pass", "review");
  await runJobs(sim.c);
  assert.equal(sim.get(big).status, "done", "done after its check passed");
  assert.equal(sim.get(check.ticket).status, "done");
  assert.deepEqual(noFitOf(sim, big), [], "the whole never ran on a worker");
  sim.advance("20m");
  assert.deepEqual(fitBreaks(sim), []);
});

test("progress or stop: a split whose chunk isn't smaller than the whole ends the recursion and asks the lead; no chunks are filed", async () => {
  sim = new Sim({ start: START, routes: ROUTES });
  learned(sim);
  await on(sim);
  const big = file(sim, BIG);
  await sim.tick();
  const [split] = kids(sim, big, "split");
  assert.ok(split);
  await sim.tick();
  const same = { chunks: [CHUNKS.chunks[0], { ...CHUNKS.chunks[1], size: "16h" }] };
  handBack(sim, split.ticket, `\`\`\`json\n${JSON.stringify(same)}\n\`\`\``);
  await runJobs(sim.c);
  assert.deepEqual(kids(sim, big, "chunk"), []);
  assert.equal(sim.get(big).status, "backlog");
  assert.equal(tree.get(sim.db, big)?.state, "asked");
  const [ask] = listAsks(sim.db, { ticket: big });
  assert.ok(ask);
  assert.equal(ask.for_whom, "lead");
  assert.match(
    ask.why,
    /Stopped \(progress\)[\s\S]*no smaller than the whole[\s\S]*Its profile: code · difficulty 10 · size 99[\s\S]*What was tried:\n- split \(size\)/,
  );
});

test("a plan with no acceptance test: research again, not split; after the last round the person is asked, and only their choice runs it as it is", async () => {
  sim = new Sim({ start: START, routes: ROUTES });
  learned(sim);
  await on(sim);
  const hard = file(sim, { ...HARD, facets: "coupling=3,openness=2,novelty=3,checkability=1,movement=1" });
  await sim.tick();
  assert.deepEqual(kids(sim, hard, "research"), [], "not much open: a plan alone");
  const [plan] = kids(sim, hard, "plan");
  assert.ok(plan);
  assert.deepEqual(await sim.tick(), [plan.ticket]);
  handBack(sim, plan.ticket, "Files: src/sessions.ts\nChange: something with the store.");
  await sim.tick(); // rescored from the plan
  assert.deepEqual(await sim.tick(), [], "still nothing clears it, and the plan named no test");
  const again = kids(sim, hard, "research");
  assert.equal(again.length, 1, "research again");
  assert.match(sim.get(again[0]?.ticket as string).brief, /couldn't write an acceptance test/);
  assert.equal(kids(sim, hard, "plan").length, 2);
  assert.deepEqual(kids(sim, hard, "split"), [], "never split");

  // The second plan's planner says it can't be specified: a proposal, set aside by the tree job.
  const second = kids(sim, hard, "plan")[1]?.ticket as string;
  assert.deepEqual(await sim.tick(), [again[0]?.ticket]);
  handBack(sim, again[0]?.ticket as string, "Nothing settles which service owns a session.");
  assert.deepEqual(await sim.tick(), [second]);
  sim.end(second, { propose: "Can't name a test: which service owns a session is undecided." });
  await runJobs(sim.c);
  assert.equal(sim.get(second).status, "cancelled");
  assert.deepEqual(await sim.tick(), [], "the last round is spent: stopped");
  assert.equal(sim.get(hard).status, "backlog");
  const [ask] = listAsks(sim.db, { ticket: hard });
  assert.ok(ask);
  assert.equal(ask.for_whom, "person");
  assert.match(ask.why, /Stopped \(untestable\)/);
  assert.match(ask.why, /What was tried:\n- reduced \(difficulty\): plan .*\n- reduced \(difficulty\): research .*, plan /);

  // The lead can't answer the person's question; another agent can't run it as it is; the person chooses to.
  assert.throws(() => answerAsk(sim?.db as Sim["db"], LEAD, ask.id, { choice: 0 }), /person's inbox/);
  assert.notEqual((await radar(sim, ["fit", "run", hard, "--why", "try it"], "agent:worker-x")).code, 0);
  answerAsk(sim.db, PERSON, ask.id, { choice: 0 });
  await runJobs(sim.c);
  assert.equal(sim.get(hard).status, "todo");
  assert.deepEqual(await sim.tick(), [hard], "it runs as it is");
  assert.deepEqual(noFitOf(sim, hard), [true], "on the likeliest, marked no-fit");
  sim.advance("20m");
  assert.deepEqual(fitBreaks(sim), [], "the person chose it: no break");
});

test("the fit-no-fit-held invariant: a no-fit run while routing is on, with no one's choice to run it as it is, is a break", async () => {
  sim = new Sim({ start: START, routes: ROUTES });
  const choice = (ticket: string) =>
    event(sim?.db as Sim["db"], "conductor", "route_chosen", ticket, {
      role: "coder",
      route: SONNET,
      p: 1,
      candidates: [{ route: SONNET }],
      advisors: [{ by: "fit", changed: true, log: { mode: "on", noFit: true, candidates: [], pick: SONNET } }],
    });
  const bare = sim.ticket("Sent straight to a worker").id;
  choice(bare);
  const chosen = sim.ticket("Run as it is by choice").id;
  event(sim.db, PERSON, "fit_run_anyway", chosen, { why: "worth a try" });
  choice(chosen);
  const broken = fitBreaks(sim).filter((v) => v.invariant === "fit-no-fit-held");
  assert.deepEqual(
    broken.map((v) => v.what.split(" ")[0]),
    [bare],
  );
});

test("shadow says what it would do, once, and runs the work as listed", async () => {
  sim = new Sim({ start: START, routes: ROUTES });
  learned(sim);
  const before = leadEvents(sim.db, 0).last;
  const hard = file(sim, HARD);
  assert.deepEqual(await sim.tick(), [hard], "shadow changes nothing");
  assert.equal(routeOf(sim, hard), SONNET, "the role's list chose");
  assert.deepEqual(blockersOf(sim.db, hard), []);
  assert.equal(tree.get(sim.db, hard), undefined);
  const news = leadEvents(sim.db, before).items.map((x) => x.text);
  assert.ok(
    news.some((t) => t.includes(`with routing on, Radar would reduce before it ran`)),
    news.join("\n"),
  );
  assert.equal(sim.count("fit_would"), 1);
  sim.advance("20m");
  assert.deepEqual(fitBreaks(sim), []);
});

test("one budget per tree: past its tickets, Radar stops and asks instead of filing more", async () => {
  sim = new Sim({ start: START, routes: ROUTES });
  learned(sim);
  await on(sim);
  assert.equal((await radar(sim, ["fit", "limits", "--tickets", "2"], PERSON)).code, 0);
  const hard = file(sim, HARD);
  await sim.tick();
  assert.equal(tree.ofRoot(sim.db, hard).length, 3, "research and a plan: the budget's two");
  const [research] = kids(sim, hard, "research");
  const [plan] = kids(sim, hard, "plan");
  await sim.tick();
  handBack(sim, research?.ticket as string, "Found nothing decisive.");
  await sim.tick();
  handBack(sim, plan?.ticket as string, "Files: src/sessions.ts\nChange: unclear.");
  await sim.tick();
  assert.deepEqual(await sim.tick(), []);
  assert.equal(tree.ofRoot(sim.db, hard).length, 3, "nothing more filed");
  assert.equal(tree.get(sim.db, hard)?.state, "asked");
  assert.match(listAsks(sim.db, { ticket: hard })[0]?.why ?? "", /Stopped \(budget\)/);
});

test("escalate before going deeper: a chunk that fails twice moves to a stronger configuration; from the strongest, the person is asked, never a split", async () => {
  sim = new Sim({ start: START, routes: ROUTES });
  learned(sim);
  await on(sim);
  const big = file(sim, BIG);
  await sim.tick();
  const [split] = kids(sim, big, "split");
  await sim.tick();
  handBack(sim, split?.ticket as string, `\`\`\`json\n${JSON.stringify({ chunks: CHUNKS.chunks.slice(0, 2) })}\n\`\`\``);
  await runJobs(sim.c);
  const [a, b] = kids(sim, big, "chunk").map((n) => n.ticket) as [string, string];
  assert.equal(movesUp(sim.c, a, SONNET), true, "a chunk moves up when it fails");
  assert.equal(movesUp(sim.c, big, SONNET), false, "other work doesn't (Sonnet isn't small)");

  // Failed twice on Sonnet (src/conductor/worker.ts escalates it so): only stronger configurations are judged.
  escalate(sim.db, a, SONNET, "its change failed Radar's checks 2 times");
  // Failed twice on Opus: nothing stronger, so the person is asked; it isn't split again.
  escalate(sim.db, b, OPUS, "its change was blocked in review (round 2)");
  assert.deepEqual(await sim.tick(), [a]);
  assert.equal(routeOf(sim, a), OPUS);
  assert.equal(sim.get(b).status, "backlog");
  assert.equal(tree.get(sim.db, b)?.state, "asked");
  assert.deepEqual(kids(sim, b, "split"), []);
  const [ask] = listAsks(sim.db, { ticket: b });
  assert.equal(ask?.for_whom, "person");
  assert.match(ask?.why ?? "", /Stopped \(escalated\)/);
});

test("the limits are the person's: an agent is refused in code and by the permission rule; the lead may read them", async () => {
  sim = new Sim({ start: START, routes: ROUTES });
  assert.notEqual((await radar(sim, ["fit", "limits", "--depth", "3"])).code, 0);
  assert.equal(limits(sim.db).depth, 2);
  assert.equal((await radar(sim, ["fit", "limits"])).code, 0);
  assert.notEqual((await radar(sim, ["fit", "limits", "--depth", "4"], PERSON)).code, 0, "at most 3");
  assert.equal((await radar(sim, ["fit", "limits", "--depth", "3"], PERSON)).code, 0);
  assert.equal(limits(sim.db).depth, 3);
  const s = sim;
  const ask = (role: string, command: string) =>
    policy({ tool: "bash", name: "Bash", input: { command }, cwd: s.w.home.root }, loadRole(s.w.home, role), s.w.home).allow;
  for (const role of ["lead", "coder"]) assert.equal(ask(role, "radar fit limits --depth 1"), false, role);
  assert.equal(ask("lead", "radar fit limits"), true, "reading them is anyone's");
  assert.equal(ask("lead", "radar fit tree ENG-1"), true);
});

test("a chunk handed back with what it found: noted on the whole", async () => {
  // Covered in the split replay; here, the note on the parent.
  sim = new Sim({ start: START, routes: ROUTES });
  learned(sim);
  await on(sim);
  const big = file(sim, BIG);
  await sim.tick();
  const [split] = kids(sim, big, "split");
  await sim.tick();
  handBack(sim, split?.ticket as string, `\`\`\`json\n${JSON.stringify(CHUNKS)}\n\`\`\``);
  await runJobs(sim.c);
  const [a] = kids(sim, big, "chunk").map((n) => n.ticket) as [string];
  await sim.tick();
  handBack(sim, a, "Done.\nFound: retries are capped at 5 in src/retry.ts:9", "review");
  await runJobs(sim.c);
  const notes = sim.db.prepare("SELECT payload FROM events WHERE kind = 'note' AND ticket = ?").all(big) as { payload: string }[];
  assert.ok(notes.some((n) => n.payload.includes("retries are capped at 5")));
  assert.equal(getTicket(sim.db, big)?.status, "todo");
});
