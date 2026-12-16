// Driving (docs/plans/driving.md): holds, autonomy levels and who may set them, the news about what isn't happening
// (src/tasks/drive.ts), the lead's backlog needing a reason, and the invariants that guard them. The conductor runs
// for real (test/sim.ts); each invariant is shown catching a violation made on purpose.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { event } from "../src/data/db.ts";
import { answerAsk, listAsks } from "../src/inbox/asks.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { loadConfig } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { perform } from "../src/resources/registry.ts";
import { holdStream, resumeStream, setAutonomy, streamAutonomy } from "../src/tasks/autonomy.ts";
import { driveTick } from "../src/tasks/drive.ts";
import { createStream, getStream } from "../src/tasks/streams.ts";
import { createTicket, getTicket, relate, setStatus } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const MIN = 60_000;
const DAY = 86_400_000;
const PERSON = "human:sim";
const LEAD = "agent:lead";
const LEAD_IN_SESSION = "human:sim via lead";

let sim: Sim;
beforeEach(() => {
  sim = new Sim({ start: "2026-12-01T09:00:00Z", poolSize: 4, maxWorkers: 3 });
  createStream(sim.db, PERSON, 3, "ui", { title: "UI", match: { titles: ["^UI"] }, reserve: 1, lend: true, checkouts: { clone: 1 } });
});
afterEach(() => sim.close());

const ctx = (actor: string) => ({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: consoleLogger("t", "off"), actor });
const ui = (title: string, actor = PERSON, o: { status?: "todo" | "backlog"; why?: string } = {}) =>
  createTicket(sim.db, actor, { title: `UI: ${title}`, repo: "clone", status: o.status ?? "todo", ...(o.why ? { backlogWhy: o.why } : {}) })
    .id;
const ids = (kind: string) => checkInvariants(sim.db).filter((v) => v.invariant === kind);
const kinds = (kind: string) =>
  (sim.db.prepare("SELECT payload FROM events WHERE kind = ? ORDER BY seq").all(kind) as { payload: string }[]).map(
    (r) => JSON.parse(r.payload) as Record<string, unknown>,
  );

test("a held stream starts nothing and lends its reserve; resuming starts its work; a hold past its date is heard once", async () => {
  const a = ui("header");
  holdStream(sim.db, PERSON, "ui", { why: "waiting on the design review", until: sim.now() + 2 * DAY });
  const general = sim.ticket("Fix the login bug").id;
  const started = await sim.run("3m");
  assert.deepEqual(started, [general], "General's work starts; ui's doesn't");
  assert.equal(sim.get(a).status, "todo");
  assert.throws(() => holdStream(sim.db, "agent:worker-rd-1", "ui", { why: "x" }), /lead's or the person's/);
  assert.throws(() => holdStream(sim.db, PERSON, "general", { why: "x" }), /General's hold lives in config/);
  assert.throws(() => holdStream(ctx(PERSON), "agent:worker-rd-1", "general", { why: "x" }), /lead's or the person's/);
  assert.throws(() => holdStream(sim.db, PERSON, "ui", { why: " " }), /--why/);

  sim.advance(2 * DAY + MIN);
  await sim.tick();
  await sim.tick();
  assert.equal(kinds("stream_hold_overdue").length, 1, "past its --until: heard once, not every tick");
  assert.match(String(kinds("stream_hold_overdue")[0]?.text), /past its --until/);

  resumeStream(sim.db, PERSON, "ui");
  assert.deepEqual(await sim.run("2m"), [a], "resumed: its ticket starts");
  assert.deepEqual(ids("held-stream-starts-nothing"), []);
});

test("invariant held-stream-starts-nothing catches a start during a hold", () => {
  const a = ui("header");
  holdStream(sim.db, LEAD_IN_SESSION, "ui", { why: "the person said wait" });
  sim.start(a);
  assert.equal(ids("held-stream-starts-nothing").length, 1);
});

test("General's hold: kept in config, read by another process, heard once when overdue, and caught by the invariant", async () => {
  const fix = sim.ticket("Fix the login bug").id;
  holdStream(ctx(PERSON), PERSON, "general", { why: "only ui for now", until: sim.now() + DAY });
  assert.deepEqual(loadConfig(sim.w.home).generalHold, {
    why: "only ui for now",
    since: sim.now(),
    until: sim.now() + DAY,
    all: false,
    by: PERSON,
  });
  assert.equal(sim.c.cfg.generalHold?.why, "only ui for now", "the caller's settings follow");
  assert.deepEqual(await sim.run("3m"), [], "nothing in General starts");
  // The lead may queue a stream's work, not General's.
  assert.throws(() => perform(ctx(LEAD), "ticket", "create", { input: { title: "Fix the signup bug", repo: "clone" } }), /General is held/);
  assert.ok(perform(ctx(LEAD), "ticket", "create", { input: { title: "UI: footer", repo: "clone" } }));
  // The person may: their queuing is theirs, and it waits for the hold like the rest.
  assert.ok(perform(ctx(PERSON), "ticket", "create", { input: { title: "Fix the signup bug", repo: "clone" } }));

  sim.advance(DAY + MIN);
  await sim.tick();
  await sim.tick();
  const overdue = kinds("stream_hold_overdue");
  assert.equal(overdue.length, 1, "past its --until: heard once");
  assert.match(String(overdue[0]?.text), /^General is held since .*past its --until.*radar stream resume general/);

  sim.start(fix);
  assert.equal(ids("held-stream-starts-nothing").length, 1, "a start in a held General is caught");
  resumeStream(ctx(PERSON), PERSON, "general");
  assert.equal(loadConfig(sim.w.home).generalHold, null);
  assert.throws(() => resumeStream(ctx(PERSON), PERSON, "general"), /General isn't held/);
});

test("invariant epic-never-starts catches a claim of a ticket that is an epic", () => {
  const t = sim.ticket("Reports").id;
  sim.start(t);
  sim.end(t, { done: true });
  assert.deepEqual(ids("epic-never-starts"), []);
  perform(ctx(PERSON), "ticket", "patch", { id: t, input: { status: "cancelled" } });
  perform(ctx(PERSON), "ticket", "patch", { id: t, input: { type: "epic" } });
  assert.equal(ids("epic-never-starts").length, 1);
});

test("autonomy 0: what the lead files is a proposal, it can't queue, and what it queued before waits", async () => {
  const before = ui("queued at level 2", LEAD);
  setAutonomy(ctx(PERSON), PERSON, "ui", { level: 0 });
  assert.deepEqual(
    streamAutonomy(sim.db, sim.c.cfg, "ui"),
    { stream: "ui", level: 0, max: 3, pinned: true, effective: 0, own: true, ownMax: false },
    "the person's level is pinned",
  );

  const filed = perform(ctx(LEAD_IN_SESSION), "ticket", "create", { input: { title: "UI: a new idea", repo: "clone" } }) as Record<
    string,
    unknown
  >;
  assert.equal(filed.status, "backlog");
  assert.ok((filed.labels as string[]).includes("proposed"), "the lead's filing is a proposal");
  const parked = ui("parked", PERSON, { status: "backlog" });
  assert.throws(() => perform(ctx(LEAD), "ticket", "patch", { id: parked, input: { status: "todo" } }), /autonomy 0|only the person/);

  assert.deepEqual(await sim.run("3m"), [], "the ticket the lead queued at level 2 waits now");
  assert.equal(sim.get(before).status, "todo");
  setStatus(sim.db, PERSON, parked, "todo");
  assert.deepEqual(await sim.run("2m"), [parked], "the person's queuing starts");
  assert.deepEqual(ids("autonomy-respected"), []);
});

test("invariant autonomy-respected catches a lead-queued start at level 0", () => {
  setAutonomy(ctx(PERSON), PERSON, "ui", { level: 0 });
  const a = ui("sneaky", LEAD);
  sim.start(a);
  assert.equal(ids("autonomy-respected").length, 1);
});

test("autonomy 1: the lead's batch waits for the person's yes in their inbox; the lead can't say it; no leaves it", async () => {
  setAutonomy(ctx(PERSON), PERSON, "ui", { level: 1 });
  const a = ui("first", LEAD);
  const b = ui("second", LEAD);
  assert.deepEqual(await sim.run("2m"), [], "nothing starts before the yes");
  const asks = listAsks(sim.db, { status: "open", for: "person" }).filter((x) => x.context.some((r) => r.startsWith("stream-batch:ui")));
  assert.equal(asks.length, 1, "one ask for the batch");
  const ask = asks[0] as NonNullable<(typeof asks)[0]>;
  assert.match(ask.question, new RegExp(`${a}.*${b}`));
  assert.throws(() => answerAsk(sim.db, LEAD_IN_SESSION, ask.id, { choice: 0 }), /theirs to answer/);
  answerAsk(sim.db, "human:sim via ui", ask.id, { choice: 0 });
  const started = await sim.run("2m");
  assert.ok(started.includes(a) && started.length >= 1, "a yes starts the batch");

  const c = ui("third", LEAD);
  await sim.tick();
  const next = listAsks(sim.db, { status: "open", for: "person" }).find((x) => x.context.some((r) => r.startsWith("stream-batch:ui")));
  assert.ok(next, "the next batch gets its own ask");
  answerAsk(sim.db, PERSON, next.id, { choice: 1 });
  await sim.run("3m");
  assert.equal(sim.get(c).status, "todo", "no leaves it for the lead");
  assert.equal(
    listAsks(sim.db, { status: "open", for: "person" }).filter((x) => x.context.some((r) => r.startsWith("stream-batch:ui"))).length,
    0,
    "and doesn't ask again",
  );
  assert.deepEqual(ids("autonomy-respected"), []);
});

test("who sets what: the lead sets a level with a reason, lowers a pinned one but never raises it; the ceiling and pins are the person's; 4 isn't built", () => {
  const lead = ctx(LEAD_IN_SESSION);
  assert.throws(() => setAutonomy(lead, LEAD_IN_SESSION, "ui", { level: 1 }), /say why/);
  setAutonomy(lead, LEAD_IN_SESSION, "ui", { level: 1, why: "the person wants to see each wave" });
  assert.equal(streamAutonomy(sim.db, sim.c.cfg, "ui").pinned, false, "the lead's level isn't a pin");
  setAutonomy(lead, LEAD_IN_SESSION, "ui", { level: 2, why: "waves are routine now" });
  assert.throws(() => setAutonomy(lead, LEAD_IN_SESSION, "ui", { max: 4 }), /person's/);
  assert.throws(() => setAutonomy(ctx(LEAD), LEAD, "ui", { pin: true }), /person's/);
  assert.throws(() => setAutonomy(ctx("agent:worker-rd-1"), "agent:worker-rd-1", "ui", { level: 0, why: "x" }), /lead's or the person's/);

  setAutonomy(ctx(PERSON), PERSON, "ui", { level: 1 });
  assert.throws(() => setAutonomy(lead, LEAD_IN_SESSION, "ui", { level: 2, why: "more" }), /pinned/);
  setAutonomy(lead, LEAD_IN_SESSION, "ui", { level: 0, why: "quiet week" });
  assert.equal(streamAutonomy(sim.db, sim.c.cfg, "ui").effective, 0, "lowering a pinned level is fine");

  assert.throws(() => setAutonomy(ctx(PERSON), PERSON, "ui", { level: 4 }), /isn't built yet/);
  setAutonomy(ctx(PERSON), PERSON, "ui", { max: 1 });
  assert.throws(() => setAutonomy(ctx(PERSON), PERSON, "ui", { level: 2 }), /above stream ui's ceiling/);
  setAutonomy(ctx(PERSON), PERSON, "ui", { max: 4, pin: false });
  assert.deepEqual(streamAutonomy(sim.db, sim.c.cfg, "ui"), {
    stream: "ui",
    level: 0,
    max: 4,
    pinned: false,
    effective: 0,
    own: true,
    ownMax: true,
  });

  const sets = kinds("autonomy_set");
  assert.ok(
    sets.every((e) => "why" in e && "field" in e && "from" in e && "to" in e),
    "each change is an event with from, to and why",
  );
  assert.equal(sets.find((e) => e.why === "quiet week")?.to, 0);
  assert.deepEqual(ids("autonomy-ceiling-is-the-persons"), []);
});

test("General's autonomy is the config's: the person's patch pins it, the lead's needs a reason and can't touch the ceiling", () => {
  const patch = (actor: string, input: Record<string, unknown>) => perform(ctx(actor), "config", "patch", { id: "config", input });
  patch(PERSON, { autonomy: 1 });
  const saved = loadConfig(sim.w.home);
  assert.deepEqual([saved.autonomy, saved.autonomyPinned], [1, true]);
  assert.throws(() => patch(LEAD_IN_SESSION, { autonomy: 0 }), /--why/);
  assert.throws(() => patch(LEAD_IN_SESSION, { autonomyMax: 4 }), /person's/);
  assert.throws(() => patch(PERSON, { autonomy: 4 }), /isn't built yet|0-3|at most/);
  assert.equal(kinds("autonomy_set").filter((e) => e.stream === null).length, 2, "General's level and pin, as events");
});

test("invariant autonomy-ceiling-is-the-persons catches an agent raising a ceiling or a pinned level", () => {
  event(sim.db, LEAD, "autonomy_set", null, { stream: "ui", field: "max", from: 2, to: 4, pinned: false, why: "" });
  event(sim.db, LEAD_IN_SESSION, "autonomy_set", null, { stream: "ui", field: "level", from: 0, to: 2, pinned: true, why: "go" });
  event(sim.db, LEAD_IN_SESSION, "autonomy_set", null, {
    stream: "ui",
    field: "level",
    from: 2,
    to: 1,
    pinned: true,
    why: "lower is fine",
  });
  event(sim.db, "agent:worker-rd-1", "config_updated", null, { changes: { autonomyMax: 4 } });
  assert.equal(ids("autonomy-ceiling-is-the-persons").length, 3);
});

test("the lead's backlog needs a reason; epics and the person's don't; the reason is kept, and cleared when it's queued", () => {
  for (const actor of [LEAD, LEAD_IN_SESSION]) assert.throws(() => ui("later", actor, { status: "backlog" }), /--why/);
  const why = ui("later", LEAD, { status: "backlog", why: "after the API decision" });
  assert.equal(getTicket(sim.db, why)?.backlog_why, "after the API decision");
  createTicket(sim.db, LEAD, { title: "Wave 5", type: "epic", status: "backlog" });
  ui("someday", PERSON, { status: "backlog" });
  setStatus(sim.db, PERSON, why, "todo");
  assert.equal(getTicket(sim.db, why)?.backlog_why, null);
  setStatus(sim.db, LEAD, why, "backlog", { reason: "the API slipped" });
  assert.equal(getTicket(sim.db, why)?.backlog_why, "the API slipped");
  assert.throws(() => perform(ctx(LEAD), "ticket", "create", { input: { title: "UI: x", repo: "clone", status: "backlog" } }), /--why/);
});

test("news goes where the level says: 0 the stream's page, 1 the person's inbox, 2 the lead", async () => {
  const heard = () => leadEvents(sim.db, 0).items.filter((i) => /stream ui: nothing ready/.test(i.text)).length;
  const last = () =>
    kinds("stream_starved")
      .filter((e) => e.stream === "ui")
      .at(-1)?.to;
  setAutonomy(ctx(PERSON), PERSON, "ui", { level: 0 });
  sim.advance(11 * MIN);
  await sim.tick();
  assert.equal(last(), "page");
  assert.equal(heard(), 0, "level 0: not the lead's news");

  setAutonomy(ctx(PERSON), PERSON, "ui", { level: 1 });
  sim.advance(41 * MIN);
  await sim.tick();
  assert.equal(last(), "inbox");
  assert.ok(
    listAsks(sim.db, { status: "open", for: "person" }).some((a) => a.context.includes("drive-starved:ui")),
    "level 1: an ask in the person's inbox",
  );
  assert.equal(heard(), 0);

  setAutonomy(ctx(PERSON), PERSON, "ui", { level: 2 });
  sim.advance(41 * MIN);
  await sim.tick();
  assert.equal(last(), "lead");
  assert.equal(heard(), 1, "level 2: the lead hears it");
});

test("invariant starved-is-reported: a stream with nothing going and no report breaks it; the report mends it", () => {
  sim.advance(15 * MIN);
  assert.equal(ids("starved-is-reported").length, 1, "nothing reported it");
  driveTick(sim.c);
  assert.deepEqual(ids("starved-is-reported"), []);
  holdStream(sim.db, PERSON, "ui", { why: "on purpose" });
  sim.advance(60 * MIN);
  assert.deepEqual(ids("starved-is-reported"), [], "a held stream isn't starved");
});

test("an on-demand stream never asks to be planned, and still runs its work when it arrives", async () => {
  perform(ctx(PERSON), "stream", "patch", { id: "ui", input: { on_demand: "true", milestone: "Header live" } });
  assert.equal(getStream(sim.db, "ui")?.on_demand, true);
  await sim.run("3h");
  assert.deepEqual(
    kinds("stream_starved").filter((e) => e.stream === "ui"),
    [],
    "no starved news, at any level, however long it waits (a milestone doesn't change that)",
  );
  assert.deepEqual(ids("starved-is-reported"), [], "and the invariant doesn't expect any");
  const a = ui("review the header");
  assert.deepEqual(await sim.run("2m"), [a], "work that arrives runs");
  perform(ctx(PERSON), "stream", "patch", { id: "ui", input: { on_demand: "false" } });
  sim.end(a, { done: true });
  setStatus(sim.db, PERSON, a, "done");
  await sim.run("15m");
  assert.equal(kinds("stream_starved").filter((e) => e.stream === "ui").length, 1, "off again: it's news when it runs dry");
});

test("a dead chain: todo tickets behind a blocker waiting on the person for a day", () => {
  const gate = ui("design sign-off");
  sim.work(gate); // its worker hands it back for the person's review
  const behind = [ui("step 1"), ui("step 2")];
  for (const id of behind) relate(sim.db, PERSON, gate, id, "blocks");
  driveTick(sim.c);
  assert.equal(kinds("chain_dead").length, 0, "a fresh review isn't dead");
  sim.advance(DAY + MIN);
  driveTick(sim.c);
  driveTick(sim.c);
  const dead = kinds("chain_dead");
  assert.equal(dead.length, 1, "news once");
  assert.equal(dead[0]?.count, 2);
  assert.match(String(dead[0]?.text), new RegExp(gate));
});

test("a stream's goal, milestone and done-when are one line each, and shown with its autonomy", () => {
  perform(ctx(PERSON), "stream", "patch", {
    id: "ui",
    input: { goal: "Ship the new UI", milestone: "Header live", done_when: "the header PR is merged" },
  });
  const s = getStream(sim.db, "ui");
  assert.deepEqual([s?.goal, s?.milestone, s?.done_when], ["Ship the new UI", "Header live", "the header PR is merged"]);
  assert.throws(() => perform(ctx(PERSON), "stream", "patch", { id: "ui", input: { goal: "two\nlines" } }), /one line/);
  const view = perform(ctx(PERSON), "stream", "get", { id: "ui" }) as Record<string, unknown>;
  assert.deepEqual([view.level, view.level_name, view.ceiling], [3, "plan", 3]);
});
