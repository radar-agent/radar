// The fit module (src/fit/), step 1 of docs/plans/matching.md: a ticket's profile given when it's filed and kept when
// it's scored again, the graded outcome of its work read from the event log (pending parts filled in later by the
// conductor's job), every routing decision in the event log with what it chose among and the chance it had, the
// reference set and its drift, and the report. Driven through the real records, conductor, PR follower and hand-back.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parse } from "../src/cli/args.ts";
import { resolve, runIn } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { MODULES } from "../src/cli/modules.ts";
import { runJobs } from "../src/conductor/jobs.ts";
import { situation } from "../src/context/situation.ts";
import { event } from "../src/data/db.ts";
import * as workers from "../src/data/tables/workers.ts";
import * as outcomes from "../src/fit/data/fit-outcomes.ts";
import * as profiles from "../src/fit/data/fit-profiles.ts";
import { gradeDue, LABEL } from "../src/fit/outcome.ts";
import { difficultyOf, kindForTicket, sizeOf } from "../src/fit/profile.ts";
import { freeze, rescore } from "../src/fit/reference.ts";
import { auc, fitReport, spearman } from "../src/fit/report.ts";
import { loadModules, type Module } from "../src/lib/modules.ts";
import { nowMs } from "../src/lib/time.ts";
import { type Ctx, perform, type Record_ } from "../src/resources/registry.ts";
import { finish } from "../src/tasks/finish.ts";
import { filePlan } from "../src/tasks/plans.ts";
import { DIFFICULTY_FACETS } from "../src/tasks/rubric.ts";
import { claim, setStatus } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const OPUS = "claude/subscription/opus";
const SONNET = "claude/subscription/sonnet";
const LEAD = "agent:lead";
let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
  loadModules(MODULES);
});

const ctx = (s: Sim, actor = LEAD): Ctx => ({ db: s.db, home: s.w.home, cfg: s.c.cfg, log: s.c.log, actor });
/** Files a ticket the way `radar new` and the web API do (the ticket resource's create). */
const file = (s: Sim, input: Record_) => perform(ctx(s), "ticket", "create", { input: { repo: "clone", ...input } }) as Record_;
/** Runs a radar command in the sim's context, its output swallowed. */
async function radar(s: Sim, words: string[], actor = LEAD): Promise<number> {
  const args = parse(words);
  const found = resolve(commands(), args.pos);
  assert.ok(found, `radar ${words.join(" ")} is a command`);
  const write = process.stdout.write;
  process.stdout.write = () => true;
  try {
    return await runIn(found.command, ctx(s, actor), { ...args, pos: found.pos });
  } finally {
    process.stdout.write = write;
  }
}
/** The conductor's jobs, a pass after the fit job's last (it runs every 5 minutes). */
async function jobs(s: Sim) {
  s.advance("6m");
  await runJobs(s.c);
}
const lint = (state: "fail" | "pass") => ({ name: "lint", state, url: null });

test("the scales: difficulty runs from the kind's alpha to 90 by the facets, size doubles every 10 points", () => {
  const easiest = { coupling: 0, openness: 0, novelty: 0, checkability: 5, movement: 0 };
  const hardest = { coupling: 5, openness: 5, novelty: 5, checkability: 0, movement: 5 };
  assert.equal(difficultyOf({}, easiest), 10);
  assert.equal(difficultyOf({}, hardest), 90);
  assert.equal(difficultyOf({}, {}), 26, "facets not given count as their usual: 1, 1, 1, 3 (inverse), 0");
  assert.equal(difficultyOf({ alpha: 20 }, easiest), 20);
  assert.deepEqual([15, 60, 240, 960].map(sizeOf), [39, 59, 79, 99]);
});

test("filing a ticket with a kind, facets and size stores its profile; scoring it again keeps the old one", async () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const t = file(sim, { title: "Retry on 503", kind: "code", facets: "coupling=3,openness=1", size: "45m" });
  const p = profiles.latest(sim.db, String(t.id));
  assert.ok(p, "the profile is stored with the ticket");
  assert.deepEqual(
    { kind: p.kind, facets: p.facets, minutes: p.minutes, size: p.size, difficulty: p.difficulty, by: p.by, source: p.source },
    { kind: "code", facets: { coupling: 3, openness: 1 }, minutes: 45, size: 55, difficulty: 32, by: LEAD, source: "filed" },
  );
  // `radar new` takes the same flags, and `radar patch ticket` / `radar fit score` change them.
  assert.equal(await radar(sim, ["new", "Explain the retry setting", "--kind", "writing", "--size", "1h30m"]), 0);
  const w = sim.db.prepare("SELECT id FROM tickets WHERE title = 'Explain the retry setting'").get() as { id: string };
  assert.equal(profiles.latest(sim.db, w.id)?.kind, "writing");
  assert.equal(profiles.latest(sim.db, w.id)?.minutes, 90);
  perform(ctx(sim), "ticket", "patch", { id: String(t.id), input: { facets: "novelty=4" } });
  assert.equal(await radar(sim, ["fit", "score", String(t.id), "--size", "2h", "--why", "the client has two retry paths"]), 0);
  const hist = profiles.history(sim.db, String(t.id));
  assert.deepEqual(
    hist.map((h) => [h.difficulty, h.size, h.source]),
    [
      [32, 55, "filed"],
      [42, 55, "rescored"],
      [42, 69, "rescored"],
    ],
    "every scoring is kept; facets merge, the rest replace",
  );
  assert.deepEqual(hist.at(-1)?.facets, { coupling: 3, openness: 1, novelty: 4 });
  // The lead's briefing shows the profile where it lists the ticket.
  assert.match(situation(sim.c), new RegExp(`${t.id} P2 "Retry on 503" \\[code · difficulty 42 · size 69 \\(2h\\)\\]`));
  assert.equal(sim.count("ticket_profiled"), 4);
});

test("a kind or facet that doesn't exist is refused, and nothing is filed", () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const s = sim;
  const before = s.db.prepare("SELECT COUNT(*) AS n FROM tickets").get() as { n: number };
  assert.throws(() => file(s, { title: "a", kind: "poetry" }), /no kind of work poetry/);
  assert.throws(() => file(s, { title: "b", kind: "code", facets: "vibes=3" }), /no facet vibes/);
  assert.throws(() => file(s, { title: "c", kind: "code", facets: "coupling=7" }), /facet=0\.\.5/);
  assert.throws(() => file(s, { title: "d", facets: "coupling=2" }), /what kind of work/);
  assert.throws(() => file(s, { title: "e", kind: "code", size: "soon" }), /expert's time/);
  assert.deepEqual(s.db.prepare("SELECT COUNT(*) AS n FROM tickets").get(), before);
});

test("without the fit module a ticket has no kind, and everything else files as before", () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const s = sim;
  loadModules(MODULES.filter((m) => m.id !== "fit"));
  assert.throws(() => file(s, { title: "a", kind: "code" }), /ticket has no field kind/);
  assert.ok(file(s, { title: "b" }).id);
});

test("a plan that lands rescores the ticket it planned: nothing left open, and its test makes it checkable", async () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const t = file(sim, { title: "Retry on 503", kind: "code", facets: "coupling=2,openness=4,checkability=1" });
  const was = profiles.latest(sim.db, String(t.id))?.difficulty as number;
  const plan = filePlan(sim.db, sim.get(String(t.id)));
  claim(sim.db, "conductor", plan, `sim-${plan}`, 3_600_000);
  finish(sim.wc, `agent:worker-${plan}`, plan, sim.get(plan).claim_epoch, "done", {
    handoff:
      "Files: src/client.ts, test/client.test.ts\nLines: 20\n\nChange: retry once on 503.\nTest: test/client.test.ts asserts one retry.",
  });
  await jobs(sim);
  const now = profiles.latest(sim.db, String(t.id));
  assert.equal(now?.source, `plan:${plan}`);
  assert.deepEqual(now?.facets, { coupling: 2, openness: 0, checkability: 4 });
  assert.ok((now?.difficulty as number) < was, `difficulty fell from ${was} to ${now?.difficulty}`);
  await jobs(sim);
  assert.equal(profiles.history(sim.db, String(t.id)).length, 2, "once per plan");
});

test("work the conductor ran and that ended done passes; the routing decision behind it is in the event log", async () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z", routes: { "*": [OPUS, SONNET] } });
  const t = String(file(sim, { title: "Retry on 503", kind: "code", facets: "coupling=1", size: "30m" }).id);
  assert.deepEqual(await sim.tick(), [t]);
  const chosen = sim.db.prepare("SELECT payload FROM events WHERE kind = 'route_chosen' AND ticket = ?").all(t) as { payload: string }[];
  assert.equal(chosen.length, 1, "one routing decision per run started");
  assert.deepEqual(JSON.parse(chosen[0]?.payload ?? "{}"), {
    role: "coder",
    stage: "build",
    from: "routes.*",
    candidates: [{ route: OPUS }, { route: SONNET }],
    route: OPUS,
    p: 1,
    by: null,
  });
  sim.advance("20m");
  const logged = () => sim?.violations().filter((v) => v.invariant === "route-logged") ?? [];
  assert.deepEqual(logged(), []);
  // A run started on a path that records no decision breaks the invariant.
  const other = String(file(sim, { title: "Started elsewhere", kind: "code" }).id);
  workers.insert(sim.db, { ticket: other, epoch: 1, cwd: sim.w.dir, started_at: nowMs() - 15 * 60_000, route: SONNET });
  assert.deepEqual(
    logged().map((v) => v.what),
    [`${other}'s run 1 started on ${SONNET} with no routing decision recorded`],
  );
  sim.end(t, { done: true });
  setStatus(sim.db, LEAD, t, "done");
  await jobs(sim);
  const o = outcomes.get(sim.db, t, LABEL);
  assert.ok(o, "graded once it ended");
  assert.deepEqual(o.parts, { done: 1, gate: null, rounds: null, stepbacks: 1, held_up: null });
  assert.deepEqual([o.grade, o.pass, o.pending, o.route, o.runs], [1, 1, 0, OPUS, 1]);
});

test("cancelled work and work moved to a stronger model fail; a gate that sent it back counts against it", () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const s = sim;
  const ran = (title: string) => {
    const id = String(file(s, { title, kind: "code" }).id);
    s.work(id);
    return id;
  };
  const cancelled = ran("Cancelled");
  setStatus(s.db, LEAD, cancelled, "cancelled");
  const escalated = ran("Escalated");
  event(s.db, "radar", "escalated", escalated, { from: "pi/local/qwen", why: "its plan says it isn't small-model work" });
  setStatus(s.db, LEAD, escalated, "done");
  const sentBack = ran("Sent back");
  // What the review gate records for a review that blocked, then one that passed (src/review/gate.ts).
  event(s.db, "radar", "gate", sentBack, { status: "blocked", head: "aaa", blocking: 1, advisory: 0, reviewers: ["a", "b"] });
  event(s.db, "radar", "gate", sentBack, { status: "pass", head: "bbb", blocking: 0, advisory: 0, reviewers: ["a", "b"] });
  setStatus(s.db, LEAD, sentBack, "done");
  const never = String(file(s, { title: "Never ran", kind: "code" }).id);
  setStatus(s.db, LEAD, never, "cancelled");
  gradeDue(s.db);
  const g = (id: string) => outcomes.get(s.db, id, LABEL);
  assert.equal(g(cancelled)?.parts.done, 0);
  assert.equal(g(cancelled)?.pass, 0);
  assert.equal(g(escalated)?.parts.done, 0);
  assert.deepEqual(g(escalated)?.facts, { escalated: true });
  assert.equal(g(sentBack)?.parts.gate, 0);
  assert.equal(g(sentBack)?.grade, 0.8, "sent back once costs the gate's 0.2, whether or not a PR gives it more parts");
  assert.equal(g(sentBack)?.pass, 1, "work that was finished after one review isn't work the configuration can't do");
  assert.equal(g(never), undefined, "work no worker ran isn't graded");
});

test("a PR's rounds count only when it could act on them, and merged work holds up only after 14 days without a revert", async () => {
  sim = new Sim({ start: "2026-12-05T11:00:00Z" });
  sim.pr(150, { checks: [lint("fail")], changedFiles: 3 });
  sim.sync();
  const t = sim.prTicket(150) as string;
  perform(ctx(sim), "ticket", "patch", { id: t, input: { kind: "code", facets: "coupling=2" } });
  sim.work(t); // round 1: the failing check
  // A round the lead queues by hand is their call, not the PR's.
  sim.round(150, "Rename the flag as the reviewer asked.");
  sim.work(t);
  sim.advance("10m");
  sim.gh.builds.set("acme/app#150", { sha: "m150abcdef12", checks: [lint("pass")] });
  sim.pr(150, { checks: [lint("pass")], state: "MERGED", headSha: "bbb", updatedAt: "2026-12-05T11:20:00Z" });
  sim.sync();
  sim.advance("5m");
  sim.sync();
  assert.equal(sim.get(t).status, "done");
  await jobs(sim);
  let o = outcomes.get(sim.db, t, LABEL);
  assert.equal(o?.parts.rounds, 1, "one round it could act on");
  assert.equal(o?.facts.rounds_not_counted, 1);
  assert.equal(o?.parts.held_up, "pending");
  assert.equal(o?.pending, 1);
  sim.advance("336h");
  await jobs(sim);
  o = outcomes.get(sim.db, t, LABEL);
  assert.deepEqual([o?.parts.held_up, o?.pending, o?.pass], [1, 0, 1], "14 days on, it held up");

  // Another merged PR, reverted within the window, didn't.
  sim.pr(160, { checks: [lint("fail")], changedFiles: 1, title: "Cache the token" });
  sim.sync();
  const u = sim.prTicket(160) as string;
  sim.work(u);
  sim.gh.builds.set("acme/app#160", { sha: "m160abcdef12", checks: [lint("pass")] });
  sim.pr(160, { checks: [lint("pass")], changedFiles: 1, title: "Cache the token", state: "MERGED", headSha: "ccc" });
  sim.sync();
  sim.advance("5m");
  sim.sync();
  await jobs(sim);
  assert.equal(outcomes.get(sim.db, u, LABEL)?.parts.held_up, "pending");
  sim.advance("48h");
  sim.pr(161, { checks: [lint("pass")], changedFiles: 1, title: 'Revert "Cache the token"' });
  sim.sync();
  await jobs(sim);
  const r = outcomes.get(sim.db, u, LABEL);
  assert.deepEqual([r?.parts.held_up, r?.pending], [0, 0]);
  assert.deepEqual(r?.facts.reverted_by, ["acme/app#161"]);
});

/** A finished, graded ticket of `kind` with these facets that passed or failed. */
function finished(s: Sim, kind: string, facets: string, pass: boolean): string {
  const id = String(file(s, { title: `${kind} ${facets}`, kind, facets, size: "1h" }).id);
  s.work(id);
  setStatus(s.db, LEAD, id, pass ? "done" : "cancelled");
  return id;
}

test("the report: outcomes by kind and difficulty band and by size, and how well difficulty predicted them", () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const s = sim;
  for (const f of ["coupling=0", "coupling=1", "coupling=0,novelty=1"]) finished(s, "code", f, true);
  for (const f of ["coupling=5,openness=5,novelty=5", "coupling=5,openness=4,novelty=5"]) finished(s, "code", f, false);
  finished(s, "research", "openness=3", true);
  gradeDue(s.db);
  const r = fitReport(s.db, 0);
  assert.equal(r.graded, 6);
  assert.deepEqual(
    r.byKind.map((x) => [x.kind, x.band, x.cell.n, x.cell.pass]),
    [
      ["code", "21–40", 3, 3],
      ["code", "61–80", 2, 0],
      ["research", "21–40", 1, 1],
    ],
  );
  assert.deepEqual(
    r.bySize.map((x) => [x.band, x.cell.n]),
    [["41–60", 6]],
  );
  assert.equal(r.auc.value, 1, "every failure was scored harder than every pass");
  assert.equal(auc([1], [1]), 0.5);
  assert.equal(spearman([1, 2, 3], [3, 2, 1]), -1);
});

test("the reference set: frozen across kinds and bands; a new scorer that moves it is reported as drift", () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const s = sim;
  for (let i = 0; i < 4; i++) finished(s, "code", `coupling=${i % 2}`, true);
  finished(s, "code", "coupling=5,openness=5,novelty=5", false);
  finished(s, "writing", "openness=2", true);
  gradeDue(s.db);
  const set = freeze(s.db, LEAD, { n: 3 });
  assert.deepEqual(set.map((r) => `${r.kind} ${r.difficulty >= 61 ? "hard" : "easy"}`).sort(), ["code easy", "code hard", "writing easy"]);
  assert.throws(() => freeze(s.db, LEAD), /frozen already/);
  assert.ok(set.every((r) => r.brief !== undefined && r.label === LABEL));
  let d = rescore(s.db);
  assert.deepEqual([d.n, d.shift, d.rank, d.drifted], [3, 0, 1, false], "the same scorer: no drift");

  // A module adds a facet every task is hard on: the scale moves.
  loadModules([
    ...MODULES,
    {
      id: "reach",
      doc: "a facet",
      register: () => DIFFICULTY_FACETS.add({ id: "reach", asks: "schema reach", usual: 5 }),
    } satisfies Module,
  ]);
  d = rescore(s.db);
  assert.equal(d.drifted, true);
  assert.ok((d.shift as number) > 5, `shift ${d.shift}`);
});

test("a ticket's kind for measuring is its profile's kind and difficulty band", () => {
  sim = new Sim({ start: "2026-12-16T09:00:00Z" });
  const t = String(file(sim, { title: "Retry on 503", kind: "code", facets: "coupling=3,openness=1" }).id);
  assert.equal(kindForTicket(sim.db, t), "code 21–40");
  assert.equal(kindForTicket(sim.db, String(file(sim, { title: "Unscored" }).id)), null);
});
