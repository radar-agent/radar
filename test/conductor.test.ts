import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { type ConductorCtx, type Launcher, type LaunchSpec, tick } from "../src/conductor/conductor.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { addRepo, slotsOf } from "../src/pool/pool.ts";
import { finish } from "../src/tasks/finish.ts";
import { createTicket, getTicket, runHeld, type Ticket, waitsForWorker } from "../src/tasks/tickets.ts";
import { g, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

class FakeLauncher implements Launcher {
  started: LaunchSpec[] = [];
  closed: string[] = [];
  failWith: string | null = null;
  async start(s: LaunchSpec) {
    if (this.failWith) throw new Error(this.failWith);
    this.started.push(s);
    return { tabId: `tab-${this.started.length}`, paneId: `pane-${this.started.length}` };
  }
  async close(w: { tabId: string | null; paneId: string | null }) {
    this.closed.push(w.paneId ?? w.tabId ?? "?");
  }
}

const conductor = (launcher: Launcher, over: Partial<ConductorCtx["cfg"]> = {}): ConductorCtx => ({
  db: w.db,
  home: w.home,
  cfg: { ...w.cfg, ...over },
  log: consoleLogger("test", "off"),
  launcher,
  workCommand: (id, epoch) => `radar work ${id} --epoch ${epoch}`,
});

const slotCount = () =>
  existsSync(join(w.home.pool, "clone")) ? readdirSync(join(w.home.pool, "clone")).filter((n) => n.startsWith("slot-")).length : 0;

test("starts no more than the pool allows, and waiting work doesn't churn claims", async () => {
  addRepo(w.pc, { path: w.clone, pool_size: 2 });
  for (let i = 0; i < 5; i++) createTicket(w.db, "t", { title: `t${i}`, repo: "clone" });
  const l = new FakeLauncher();
  const c = conductor(l, { maxWorkers: 10 });
  const r1 = await tick(c);
  assert.equal(r1.started.length, 2);
  assert.equal(r1.waiting.length, 3);
  const events = () => (w.db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n;
  const before = events();
  for (let i = 0; i < 5; i++) await tick(c);
  assert.equal(events(), before, "nothing claimed and released while the pool is full");
  assert.equal(slotCount(), 2);
  assert.ok(l.started.every((s) => s.env.COMPOSE_PROJECT_NAME?.startsWith("radar-clone-s")));
});

test("regression: a start that keeps failing can't multiply checkouts (the multiplying-checkouts bug)", async () => {
  addRepo(w.pc, { path: w.clone, pool_size: 3 });
  const t = createTicket(w.db, "t", { title: "doomed", repo: "clone" });
  const l = new FakeLauncher();
  l.failWith = "harness.yaml doesn't fit its schema";
  const c = conductor(l, { retryBaseMs: 1 });
  let now = Date.now();
  for (let i = 0; i < 100; i++) {
    await tick(c, now);
    now += 60_000;
  }
  assert.equal(slotCount(), 1, "one checkout, reused");
  assert.equal(slotsOf(w.db, "clone")[0]?.state, "free");
  const branches = g(w.clone, "branch", "--format=%(refname:short)")
    .split("\n")
    .filter((b) => b.startsWith("radar/"));
  assert.deepEqual(branches, [getTicket(w.db, t.id)?.branch]);
  const after = getTicket(w.db, t.id);
  assert.equal(after?.status, "backlog", "parked for a human after maxAttempts");
  assert.equal(after?.attempts, 3);
  assert.match(after?.last_error ?? "", /harness\.yaml/);
});

test("an expired lease is reaped: work saved, slot freed, ticket retried later", async () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "t", { title: "x", repo: "clone" });
  const l = new FakeLauncher();
  const c = conductor(l, { leaseMs: 1000, heartbeatMs: 100 });
  const now = Date.now();
  await tick(c, now);
  assert.equal(getTicket(w.db, t.id)?.status, "in_progress");
  const r = await tick(c, now + 5000);
  assert.deepEqual(r.reaped, [t.id]);
  assert.ok(waitsForWorker(getTicket(w.db, t.id) as Ticket), "its run wants the next worker");
  assert.equal(slotsOf(w.db, "clone")[0]?.state, "free");
});

test("a worker runs in a labelled pane of the shared workers tab, closed soon after a clean hand-back and later after a failure", async () => {
  addRepo(w.pc, { path: w.clone, pool_size: 2 });
  const ok = createTicket(w.db, "t", { title: "Make the login test pass reliably on CI under load", repo: "clone" });
  const bad = createTicket(w.db, "t", { title: "y", repo: "clone" });
  const l = new FakeLauncher();
  const c = conductor(l, { tabGraceMs: 1000, failedTabGraceMs: 60_000 });
  await tick(c);
  assert.deepEqual(
    l.started.map((s) => s.group),
    ["workers", "workers"],
  );
  assert.match(
    l.started.find((s) => s.label === ok.id)?.title ?? "",
    new RegExp(`^Make the login test pass reliably on CI under load · ${ok.id}$`),
  );
  const pane = (id: string) => `pane-${l.started.findIndex((s) => s.label === id) + 1}`;
  const epoch = (id: string) => getTicket(w.db, id)?.claim_epoch as number;
  finish({ db: w.db, home: w.home, cfg: c.cfg, log: c.log }, "agent", ok.id, epoch(ok.id), "review", { handoff: "done" });
  finish({ db: w.db, home: w.home, cfg: c.cfg, log: c.log }, "agent", bad.id, epoch(bad.id), "todo", { error: "crashed" });
  await tick(c);
  assert.equal(l.closed.length, 0);
  await tick(c, Date.now() + 2000);
  assert.deepEqual(l.closed, [pane(ok.id)], "the clean one closes after tabGraceMs");
  await tick(c, Date.now() + 61_000);
  assert.ok(l.closed.includes(pane(bad.id)), "the failed one after failedTabGraceMs");
  assert.equal(getTicket(w.db, ok.id)?.status, "review");
});

test("regression: an agent that hands its ticket back itself isn't killed by the next heartbeat", async () => {
  const { claim } = await import("../src/tasks/tickets.ts");
  const { runWorker } = await import("../src/conductor/worker-api.ts");
  const t = createTicket(w.db, "t", { title: "research it" });
  const { epoch } = claim(w.db, "t", t.id, "w1", 5_000);
  const cfg = { ...w.cfg, heartbeatMs: 40, leaseMs: 5_000 };
  const c = { db: w.db, home: w.home, cfg, log: consoleLogger("test", "off") };
  process.env.RADAR_WORKER_COMMAND = JSON.stringify(["sh", "-c", "sleep 0.6; exit 0"]);
  try {
    const running = runWorker(c, t.id, epoch);
    await new Promise((r) => setTimeout(r, 150));
    finish(c, `agent:worker-${t.id}`, t.id, epoch, "review", { handoff: "done, see branch" }); // what `radar done` does
    assert.equal(await running, 0, "the agent ran to its own end instead of being stopped");
  } finally {
    delete process.env.RADAR_WORKER_COMMAND;
  }
  assert.equal(getTicket(w.db, t.id)?.status, "review");
  assert.match(getTicket(w.db, t.id)?.handoff ?? "", /done, see branch/);
});

test("regression: a ticket the lead hands back while its agent runs stops the agent (slot-3, 2026-11-30)", async () => {
  // `radar done <id> --status todo` on a running ticket gives back its claim and slot, so its agent must stop: the
  // checkout goes to the next ticket.
  const { claim } = await import("../src/tasks/tickets.ts");
  const { runWorker } = await import("../src/conductor/worker-api.ts");
  const t = createTicket(w.db, "t", { title: "research it" });
  const { epoch } = claim(w.db, "t", t.id, "w1", 5_000);
  const c = { db: w.db, home: w.home, cfg: { ...w.cfg, heartbeatMs: 40, leaseMs: 5_000 }, log: consoleLogger("test", "off") };
  process.env.RADAR_WORKER_COMMAND = JSON.stringify(["sh", "-c", "sleep 20; exit 0"]);
  const t0 = Date.now();
  try {
    const running = runWorker(c, t.id, epoch);
    await new Promise((r) => setTimeout(r, 150));
    finish(c, "human:me via lead", t.id, epoch, "todo"); // what `radar done <id>` does from the lead's shell
    await running;
  } finally {
    delete process.env.RADAR_WORKER_COMMAND;
  }
  assert.ok(Date.now() - t0 < 5_000, "the agent was stopped, not left to run");
  assert.equal(getTicket(w.db, t.id)?.status, "todo");
});

test("a stop asked of a running worker saves its uncommitted work as a WIP commit, then frees the slot", async () => {
  const { claim } = await import("../src/tasks/tickets.ts");
  const { runWorker } = await import("../src/conductor/worker-api.ts");
  const { handBackClaimed } = await import("../src/tasks/finish.ts");
  const { lease, slotOfTicket } = await import("../src/pool/pool.ts");
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "t", { title: "build it", repo: "clone" });
  const { epoch } = claim(w.db, "t", t.id, "w1", 60_000);
  const slot = lease(w.pc, t.id, { deps: false });
  const c = { db: w.db, home: w.home, cfg: { ...w.cfg, heartbeatMs: 60_000, leaseMs: 60_000 }, log: consoleLogger("test", "off") };
  // The agent writes a file and keeps going.
  process.env.RADAR_WORKER_COMMAND = JSON.stringify(["sh", "-c", "echo half > half-done.ts; sleep 20; exit 0"]);
  try {
    w.db.prepare("INSERT INTO workers (ticket, epoch, cwd, started_at) VALUES (?, ?, ?, ?)").run(t.id, epoch, slot.path, Date.now());
    const running = runWorker(c, t.id, epoch);
    await new Promise((r) => setTimeout(r, 400));
    // `radar patch ticket <id> --status todo` from the lead: the worker is asked, and the ticket waits for it.
    assert.equal(handBackClaimed(c, "human:me via lead", t.id, "todo", { handoff: "paused for rd-21we5u" }), "asked");
    assert.equal(getTicket(w.db, t.id)?.status, "in_progress", "the slot isn't freed under the running agent");
    await running;
  } finally {
    delete process.env.RADAR_WORKER_COMMAND;
  }
  const after = getTicket(w.db, t.id);
  assert.ok(after && runHeld(after), "back in its run's hands, for the run's next worker");
  assert.match(after?.handoff ?? "", /paused for rd-21we5u/);
  assert.equal(after?.attempts, 0, "a stop someone asked for costs no attempt");
  assert.equal(slotOfTicket(w.db, t.id), null, "the slot is free");
  assert.equal(slotsOf(w.db, "clone")[0]?.state, "free");
  assert.equal(g(slot.path, "status", "--porcelain"), "", "nothing left behind for the next ticket");
  assert.match(g(w.clone, "log", "-1", "--format=%B", `refs/heads/${after?.branch}`), /Radar-WIP: true/);
  assert.equal(g(w.clone, "show", `refs/heads/${after?.branch}:half-done.ts`), "half");
});

test("a stop its worker never answers (the worker is gone) is handed on by the conductor, where it was asked to go", async () => {
  const { claim } = await import("../src/tasks/tickets.ts");
  const { handBackClaimed, handOnUnansweredStops, STOP_WAIT_MS } = await import("../src/tasks/finish.ts");
  const t = createTicket(w.db, "t", { title: "research it" });
  const { epoch } = claim(w.db, "t", t.id, "w1", 600_000);
  w.db.prepare("INSERT INTO workers (ticket, epoch, cwd, started_at) VALUES (?, ?, ?, ?)").run(t.id, epoch, w.home.context, Date.now());
  const c = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("test", "off") };
  assert.equal(handBackClaimed(c, "human:me", t.id, "review"), "asked");
  assert.deepEqual(handOnUnansweredStops(c), [], "it gets its time to answer");
  assert.deepEqual(handOnUnansweredStops(c, Date.now() + STOP_WAIT_MS + 1000), [t.id]);
  assert.equal(getTicket(w.db, t.id)?.status, "review");
  assert.equal(getTicket(w.db, t.id)?.attempts, 0);
});

test("pool repair --save keeps a broken slot's uncommitted work on a salvage ref and frees it, moving no branch", async () => {
  const { lease, repairSlot } = await import("../src/pool/pool.ts");
  const { writeFileSync } = await import("node:fs");
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "t", { title: "build it", repo: "clone" });
  const { claim } = await import("../src/tasks/tickets.ts");
  claim(w.db, "t", t.id, "w1", 60_000);
  const slot = lease(w.pc, t.id, { deps: false });
  const head = g(slot.path, "rev-parse", "HEAD");
  writeFileSync(join(slot.path, "README.md"), "changed\n");
  writeFileSync(join(slot.path, "new.ts"), "new\n");
  w.db.prepare("UPDATE slots SET state='broken', ticket=NULL, broken_why='dirty' WHERE repo='clone'").run();

  assert.throws(() => repairSlot(w.pc, "clone", slot.idx), /--save/, "without --save it says how");
  const s = repairSlot(w.pc, "clone", slot.idx, { save: true });
  assert.equal(s.state, "free");
  assert.match(s.saved ?? "", /^refs\/radar\/salvage\/slot-clone-\d+\/\d+$/);
  assert.equal(g(slot.path, "status", "--porcelain"), "");
  assert.equal(g(w.clone, "show", `${s.saved}:new.ts`), "new");
  assert.equal(g(w.clone, "show", `${s.saved}:README.md`), "changed");
  assert.equal(g(w.clone, "rev-parse", `${s.saved}^`), head, "saved off the slot's HEAD");
  assert.equal(g(w.clone, "rev-parse", `refs/heads/${getTicket(w.db, t.id)?.branch}`), head, "the ticket's branch didn't move");
});

/** A slot left the way a cherry-pick of several commits leaves it once a commit lands mid-way: files clean, the pick's
 *  sequencer still there, so git refuses every switch. Returns the slot's path. */
async function slotMidCherryPick(): Promise<string> {
  const { lease } = await import("../src/pool/pool.ts");
  const { writeFileSync } = await import("node:fs");
  const { claim } = await import("../src/tasks/tickets.ts");
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  g(w.clone, "switch", "-q", "-c", "carry");
  for (const f of ["README.md", "a.txt"]) {
    writeFileSync(join(w.clone, f), `carried ${f}\n`);
    g(w.clone, "add", "-A");
    g(w.clone, "commit", "-qm", `carry ${f}`);
  }
  g(w.clone, "switch", "-q", "main");
  const t = createTicket(w.db, "t", { title: "carry", repo: "clone" });
  claim(w.db, "t", t.id, "w1", 60_000);
  const slot = lease(w.pc, t.id, { deps: false });
  writeFileSync(join(slot.path, "README.md"), "mine\n");
  g(slot.path, "commit", "-qam", "mine");
  assert.throws(() => g(slot.path, "cherry-pick", "main..carry"));
  g(slot.path, "commit", "-qam", "resolved");
  assert.throws(() => g(slot.path, "switch", "--detach"), /while cherry-picking/, "the state that jams a checkout");
  // Given back as an older release left it: free, on the branch, the pick still in progress.
  w.db.prepare("UPDATE slots SET state='free', ticket=NULL WHERE repo='clone'").run();
  return slot.path;
}

test("a lease ends a cherry-pick left in progress in a clean checkout, then switches", async () => {
  const { lease } = await import("../src/pool/pool.ts");
  const { opsInProgress } = await import("../src/pool/git.ts");
  const { claim } = await import("../src/tasks/tickets.ts");
  const path = await slotMidCherryPick();
  assert.deepEqual(opsInProgress(path), ["cherry-pick"]);
  const next = createTicket(w.db, "t", { title: "next", repo: "clone" });
  claim(w.db, "t", next.id, "w2", 60_000);
  const s = lease(w.pc, next.id, { deps: false });
  assert.equal(s.path, path);
  assert.deepEqual(opsInProgress(path), []);
  assert.equal(g(path, "branch", "--show-current"), getTicket(w.db, next.id)?.branch);
});

test("pool repair ends a cherry-pick left in progress and frees the checkout only once it can switch", async () => {
  const { repairSlot } = await import("../src/pool/pool.ts");
  const { opsInProgress } = await import("../src/pool/git.ts");
  const path = await slotMidCherryPick();
  w.db.prepare("UPDATE slots SET state='broken', broken_why='cannot switch branch while cherry-picking' WHERE repo='clone'").run();
  const s = repairSlot(w.pc, "clone", 1);
  assert.equal(s.state, "free");
  assert.deepEqual(opsInProgress(path), []);
  assert.equal(g(path, "branch", "--show-current"), "", "detached");
});

test("a lease that fails because of its checkout breaks the checkout, not the ticket: no attempt, and Radar hears", async () => {
  const { writeFileSync } = await import("node:fs");
  const { leadEvents } = await import("../src/lead/wake.ts");
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const c = conductor(new FakeLauncher());
  const first = createTicket(w.db, "t", { title: "first", repo: "clone" });
  await tick(c);
  const slot = slotsOf(w.db, "clone")[0]?.path as string;
  // Something outside any run left the checkout dirty after it was given back.
  w.db.prepare("UPDATE tickets SET status='done', claimed_by=NULL WHERE id = ?").run(first.id);
  w.db.prepare("UPDATE slots SET state='free', ticket=NULL WHERE repo='clone'").run();
  writeFileSync(join(slot, "stray.txt"), "left behind\n");

  const t = createTicket(w.db, "t", { title: "next", repo: "clone" });
  const r = await tick(c);
  assert.deepEqual(r.started, []);
  const after = getTicket(w.db, t.id);
  assert.ok(after && runHeld(after), "still its run's, for the next worker");
  assert.equal(after?.attempts, 0, "the checkout failed, not the ticket");
  assert.equal(slotsOf(w.db, "clone")[0]?.state, "broken");
  const news = leadEvents(w.db, 0)
    .items.map((i) => i.text)
    .join("\n");
  assert.match(news, /the checkout clone\/slot-1 is broken and out of use .*radar pool repair clone 1/);
});

test("agents dying within seconds at no cost, three in a row, hold new starts; one real run clears it", async () => {
  const { agentsFailing, CRASH_RUN, HOLD_MS } = await import("../src/conductor/conductor.ts");
  const { event } = await import("../src/data/db.ts");
  const { nowMs } = await import("../src/lib/time.ts");
  const exit = (quick: boolean, why?: string) =>
    event(w.db, "agent:worker-x", "agent_exit", null, { code: quick ? 1 : 0, quick, ...(why ? { why } : {}) });
  exit(true, "Claude AI usage limit reached");
  exit(true);
  assert.equal(agentsFailing(w.db, nowMs()), null, "two isn't a pattern");
  exit(true);
  const held = agentsFailing(w.db, nowMs());
  assert.equal(CRASH_RUN, 3);
  assert.match(held?.why ?? "", /usage limit/, "the reason, from whichever crash gave one");
  assert.equal(agentsFailing(w.db, nowMs() + HOLD_MS), null, "after the hold, one try goes through");
  exit(false);
  assert.equal(agentsFailing(w.db, nowMs()), null, "a run that worked ends it");
});

test("a usage limit holds starts until it resets, from the first one; radar resume ends any hold", async () => {
  const { agentsFailing, LIMIT_HOLD_MS, resetTime } = await import("../src/conductor/conductor.ts");
  const { event } = await import("../src/data/db.ts");
  const { nowMs } = await import("../src/lib/time.ts");
  const reset = Math.floor((nowMs() + 3 * 3600_000) / 1000);
  assert.equal(resetTime(`Claude AI usage limit reached|${reset}`), reset * 1000);
  assert.equal(
    resetTime("429 quota exceeded, retry after 2026-11-28T03:00:00Z"),
    Temporal.Instant.from("2026-11-28T03:00:00Z").epochMilliseconds,
  );
  event(w.db, "agent:worker-x", "agent_exit", null, { code: 1, quick: true, why: `Claude AI usage limit reached|${reset}` });
  const held = agentsFailing(w.db, nowMs());
  assert.equal(held?.kind, "limit");
  assert.equal(held?.resets, reset * 1000, "it knows when the limit resets, not a fixed ten minutes");
  assert.ok((held?.until ?? 0) - nowMs() <= 3600_000 + 1000, "but one worker tries within the hour, in case it was lifted early");
  assert.equal(agentsFailing(w.db, reset * 1000 + 1), null, "then workers start on their own");
  event(w.db, "human:me", "workers_resumed", null, {});
  assert.equal(agentsFailing(w.db, nowMs()), null, "the person says it's back");
  event(w.db, "agent:worker-y", "agent_exit", null, { code: 1, quick: true, why: "You've hit your limit" });
  const later = agentsFailing(w.db, nowMs());
  assert.equal(later?.kind, "limit");
  assert.ok((later?.until ?? 0) - nowMs() <= LIMIT_HOLD_MS, "no reset time: try again in half an hour");
});

test("Claude Code's own limit messages: a 5-hour or weekly limit holds until the wall-clock time it gives, costs the ticket nothing, and one worker goes first after", async () => {
  const { agentsFailing, isUsageLimit, probing, resetTime } = await import("../src/conductor/conductor.ts");
  const { event } = await import("../src/data/db.ts");
  const { createTicket, claim, release, getTicket } = await import("../src/tasks/tickets.ts");
  const { setSystemOffset } = await import("../src/lib/time.ts");
  setSystemOffset(null); // the system clock agrees with Node's zone data here; the next test covers when it doesn't
  const why = "You've hit your 5-hour limit · resets 8:40pm (America/Denver)";
  assert.ok(isUsageLimit(why) && isUsageLimit("You've hit your weekly limit · resets Dec 3, 9am (UTC)"));
  const at = Temporal.ZonedDateTime.from("2026-11-27T20:04:47[America/Denver]").epochMilliseconds;
  const reset = resetTime(why, at) as number;
  assert.equal(Temporal.Instant.fromEpochMilliseconds(reset).toZonedDateTimeISO("America/Denver").toPlainTime().toString(), "20:40:00");
  assert.ok(reset > at && reset - at < 3600_000, "today's 8:40pm, not tomorrow's");
  const late = Temporal.ZonedDateTime.from("2026-11-27T21:00:00[America/Denver]").epochMilliseconds;
  assert.ok((resetTime(why, late) as number) - late <= 5 * 3600_000, "past it: never more than the five hours it's named for");
  const daily = "Your limit resets 8:40pm (America/Denver)";
  const later = Temporal.ZonedDateTime.from("2026-11-27T23:00:00[America/Denver]").epochMilliseconds;
  assert.ok((resetTime(daily, later) as number) - later > 20 * 3600_000, "well past: tomorrow's");
  const skew = Temporal.ZonedDateTime.from("2026-11-27T20:50:00[America/Denver]").epochMilliseconds;
  assert.equal((resetTime(daily, skew) as number) - skew, 50 * 60_000, "just past: the agent's zone is an hour off ours");
  assert.equal(
    Temporal.Instant.fromEpochMilliseconds(resetTime("You've hit your weekly limit · resets Dec 3, 9am (UTC)", at) as number).toString(),
    "2026-12-03T09:00:00Z",
  );

  const { nowMs } = await import("../src/lib/time.ts");
  const soon = Temporal.Instant.fromEpochMilliseconds(nowMs() + 30 * 60_000).toZonedDateTimeISO("UTC");
  const h = soon.hour % 12 || 12;
  const live = `You've hit your 5-hour limit · resets ${h}:${String(soon.minute).padStart(2, "0")}${soon.hour < 12 ? "am" : "pm"} (UTC)`;
  event(w.db, "agent:worker-x", "agent_exit", null, { code: 1, quick: true, why: live });
  const held = agentsFailing(w.db, nowMs());
  assert.equal(held?.kind, "limit", "one is enough");
  assert.ok(
    Math.abs((held?.until ?? 0) - soon.with({ second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 }).epochMilliseconds) < 1000,
    "and it waits for the reset",
  );
  assert.equal(probing(w.db), true, "after it, one worker at a time");

  const t = createTicket(w.db, "t", { title: "x", status: "todo" });
  const c1 = claim(w.db, "conductor", t.id, "w", 60_000);
  release(w.db, "agent:worker-x", t.id, c1.epoch, { to: "todo", error: why, agentDown: true });
  const after = getTicket(w.db, t.id);
  assert.equal(after?.attempts, 0, "not the ticket's attempt");
  assert.equal(after?.status, "todo");
  assert.equal(after?.defer_until, null, "no back-off: the hold waits instead");
});

test("Codex's own limit messages: 'try again at 9:41 PM' holds until that time on the machine's clock; a lost login is a hold too", async () => {
  const { isAgentDown, isLoggedOut, isUsageLimit, resetTime } = await import("../src/conductor/conductor.ts");
  const { nowMs, setSystemOffset, systemZone } = await import("../src/lib/time.ts");
  setSystemOffset(null);
  // codex-cli's own words (from its binary): the limit, then when it lifts, in the machine's local time, no zone named.
  const why =
    "You've hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at 9:41 PM.";
  assert.ok(
    isUsageLimit(why) && isUsageLimit("You've hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits"),
  );
  const z = systemZone(nowMs());
  const at = Temporal.ZonedDateTime.from(`2026-12-03T20:04:00[${z}]`).epochMilliseconds;
  const reset = resetTime(why, at) as number;
  assert.equal(Temporal.Instant.fromEpochMilliseconds(reset).toZonedDateTimeISO(z).toPlainTime().toString(), "21:41:00", "today's 9:41 PM");
  assert.ok(reset > at && reset - at < 2 * 3600_000);
  const dated = resetTime("You've hit your usage limit. Try again at Dec 4th, 2026 9:41 PM.", at) as number;
  assert.equal(
    Temporal.Instant.fromEpochMilliseconds(dated).toZonedDateTimeISO(z).toPlainDateTime().toString(),
    "2026-12-04T21:41:00",
    "a date with a year is that day",
  );
  for (const lost of [
    "Your access token could not be refreshed. Please log out and sign in again.",
    "Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.",
  ])
    assert.ok(isLoggedOut(lost) && isAgentDown(lost), lost);
  assert.equal(
    isAgentDown("Not inside a trusted directory and --skip-git-repo-check was not specified."),
    false,
    "its other failures are the ticket's",
  );
});

test("when Node's zone data and the system clock disagree, local times follow the system clock", async () => {
  const { local, localZone, setSystemOffset, zone, nowMs } = await import("../src/lib/time.ts");
  const { resetTime } = await import("../src/conductor/conductor.ts");
  const now = nowMs();
  const nodeMin = Math.round(Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone()).offsetNanoseconds / 60e9);
  try {
    setSystemOffset(nodeMin);
    assert.equal(localZone(now), zone(), "agreeing: the named zone");
    setSystemOffset(nodeMin - 60); // the system says an hour earlier (standard time by the system, daylight time by Node's data)
    const sys = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(localZone(now));
    assert.equal(sys.offsetNanoseconds / 60e9, nodeMin - 60);
    assert.equal(local(now, "time"), sys.toPlainTime().toString({ smallestUnit: "second" }), "displayed as your screen's clock shows it");
    const next = sys.add({ hours: 2 });
    const h = next.hour % 12 || 12;
    const r = resetTime(`You've hit your 5-hour limit · resets ${h}${next.hour < 12 ? "am" : "pm"} (${zone()})`, now) as number;
    assert.equal(
      Temporal.Instant.fromEpochMilliseconds(r).toZonedDateTimeISO(localZone(now)).hour,
      next.hour,
      "the agent's wall time read on the system's clock",
    );
  } finally {
    setSystemOffset(undefined);
  }
});

test("a lost login holds workers and costs no attempts, and the lead hears it", async () => {
  const { agentsFailing, isAgentDown } = await import("../src/conductor/conductor.ts");
  const { event } = await import("../src/data/db.ts");
  const { nowMs } = await import("../src/lib/time.ts");
  assert.ok(isAgentDown("Not logged in · Please run /login"));
  assert.ok(!isAgentDown("TypeError: x is undefined"));
  event(w.db, "human:me", "workers_resumed", null, {});
  event(w.db, "agent:worker-z", "agent_exit", null, { code: 1, quick: true, why: "Not logged in · Please run /login" });
  const held = agentsFailing(w.db, nowMs());
  assert.equal(held?.kind, "login", "one is enough");
  assert.equal(agentsFailing(w.db, nowMs() + 11 * 60_000), null, "then one tries again");
});
