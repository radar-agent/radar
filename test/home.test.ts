// The home page's summary (/api/home, src/ui/home.ts): what waits on the person first, each workstream with its
// progress and flags, who's working where, PRs that need the person, machines, today's usage against the week, and
// what's broken. A quiet system's summary is short: nothing healthy is listed.
// biome-ignore-all lint/suspicious/noExplicitAny: JSON from the API under test
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { parse } from "../src/cli/args.ts";
import { runIn } from "../src/cli/command.ts";
import { event } from "../src/data/db.ts";
import { createAsk } from "../src/inbox/asks.ts";
import { AckError, acknowledgeInvariants } from "../src/invariants/acks.ts";
import { evalAck } from "../src/invariants/cli.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setClock } from "../src/lib/time.ts";
import type { Ctx } from "../src/resources/registry.ts";
import { holdStream } from "../src/tasks/autonomy.ts";
import { createStream } from "../src/tasks/streams.ts";
import { createTicket } from "../src/tasks/tickets.ts";
import { homeSummary } from "../src/ui/home.ts";
import { startUi } from "../src/ui/server.ts";
import { type World, world } from "./helpers.ts";

const PERSON = "human:me";
const MIN = 60_000;
const T0 = Date.parse("2026-12-03T09:00:00Z");
let w: World;
let c: Ctx;
beforeEach(() => {
  setClock(T0);
  w = world();
  c = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: PERSON };
});
afterEach(() => {
  setClock(null);
  w.cleanup();
});

/** A ticket in the hands of a worker on `machine` (as the conductor or a node leaves it). */
function running(title: string, machine: string, startedAgo: number): string {
  const id = createTicket(w.db, PERSON, { title }).id;
  w.db.prepare("UPDATE tickets SET status = 'in_progress', claimed_by = 'w1', claim_epoch = 1 WHERE id = ?").run(id);
  w.db
    .prepare(
      "INSERT INTO workers (ticket, epoch, cwd, started_at, route, machine) VALUES (?, 1, '/x', ?, 'claude/subscription/opus@high', ?)",
    )
    .run(id, T0 - startedAgo, machine);
  return id;
}

const pr = (n: number, o: { kind?: "ours" | "review"; shepherd?: boolean; waiting: string; items?: number; settled?: boolean }) =>
  w.db
    .prepare(
      "INSERT INTO prs (key, owner, name, number, kind, title, url, state, status, created_at, updated_at, shepherd) VALUES (?, 'acme', 'app', ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?)",
    )
    .run(
      `acme/app#${n}`,
      n,
      o.kind ?? "ours",
      `PR ${n}`,
      `https://example.test/pr/${n}`,
      JSON.stringify({
        snap: { title: `PR ${n}` },
        items: Array.from({ length: o.items ?? 0 }, (_, i) => ({ key: `k${i}`, kind: "check", text: "ci" })),
        settled: o.settled ?? true,
        waiting: o.waiting,
        readAt: T0,
      }),
      T0,
      T0,
      o.shepherd === false ? 0 : 1,
    );

test("a quiet system: nothing waits on the person, nothing broken, no streams listed but General's work", () => {
  const h = homeSummary(c, T0);
  assert.equal(h.inbox.count, 0);
  assert.equal(h.inbox.top, null);
  assert.deepEqual(h.broken, []);
  assert.deepEqual(h.streams, [], "General with no open work takes no space");
  assert.equal(h.workers.running, 0);
  assert.deepEqual(h.prs.yours, []);
  assert.equal(h.machines.online, 1, "this machine");
  assert.deepEqual(h.machines.offline, []);
});

test("the whole system: inbox first, streams with progress and flags, workers by machine, PRs, machines, usage, what's broken", async () => {
  // Two streams: catalog held past its date, docs starved (a reserved worker and nothing ready for half an hour).
  createStream(w.db, PERSON, 5, "catalog", {
    title: "Catalog",
    match: { titles: ["^Catalog"] },
    goal: "Ship the filters",
    milestone: "wave 4",
    reserve: 1,
  });
  createStream(w.db, PERSON, 5, "docs", { title: "Docs", match: { titles: ["^Docs"] }, reserve: 1 });
  const done = createTicket(w.db, PERSON, { title: "Catalog: price facet" }).id;
  w.db.prepare("UPDATE tickets SET status = 'done' WHERE id = ?").run(done);
  createTicket(w.db, PERSON, { title: "Catalog: size facet" });
  holdStream(w.db, PERSON, "catalog", { why: "waiting on the pricing API", until: T0 + 30 * MIN });
  const a = running("Catalog: brand facet", "local", 12 * MIN);
  const b = running("Fix the login redirect", "mac-mini", 3 * MIN);
  running("Add the audit log", "mac-mini", 1 * MIN);

  // The inbox: a rule waiting and an ask; the ask is what matters most.
  createAsk(w.db, "agent:lead", { question: "Which pricing API version do we target?", ticket: b });
  // Machines: one worker machine online (it's running work), one gone quiet.
  for (const [name, seen] of [
    ["mac-mini", T0 + 40 * MIN - 20_000],
    ["gpu-box", T0 - 3 * 3_600_000],
  ] as const)
    w.db
      .prepare(
        "INSERT INTO machines (name, kind, enabled, labels, notes, created_at, updated_at, last_seen, token_hash) VALUES (?, 'node', 1, '[]', '', ?, ?, ?, 'joined')",
      )
      .run(name, T0, T0, seen);
  // PRs: one approved (yours to merge), one review requested, one Radar is fixing, one waiting on others.
  pr(1, { waiting: "approved and green: ready for you to merge" });
  pr(2, { kind: "review", waiting: "green and mergeable: waiting for a review" });
  pr(3, { waiting: "2 thing(s) to fix", items: 2, settled: false });
  pr(4, { waiting: "green and mergeable: waiting for a review" });
  pr(5, { shepherd: false, waiting: "not shepherded: 1 thing(s) to fix", items: 1, settled: false });
  // Usage: today and earlier this week.
  const req = w.db.prepare(
    "INSERT INTO requests (at, ticket, epoch, session, seq, ms, input, cache_read, cache_write, output) VALUES (?, ?, 1, ?, ?, ?, ?, 0, 0, ?)",
  );
  req.run(T0 - 10 * MIN, a, "s1", 1, 60_000, 1000, 500);
  req.run(T0 - 5 * MIN, a, "s1", 2, 60_000, 2000, 500);
  req.run(T0 - 3 * 86_400_000, a, "s0", 1, 120_000, 10_000, 1000);
  // Broken: an invariant, and a connection held at a usage limit.
  event(w.db, "conductor", "invariant_broken", null, {
    invariant: "held-stream-starts-nothing",
    what: "rd-x started while catalog was held",
  });
  event(w.db, "agent:worker-rd-y", "agent_exit", null, {
    code: 1,
    ms: 4000,
    usd: 0,
    quick: true,
    why: "You've hit your 5-hour limit · resets 11am",
    account: "claude/subscription",
  });

  setClock(T0 + 40 * MIN);
  const h = homeSummary(c, T0 + 40 * MIN);

  assert.equal(h.inbox.count, 1);
  assert.equal(h.inbox.top?.kind, "ask");
  assert.match(h.inbox.top?.title ?? "", /pricing API version/);

  const cat = h.streams.find((s) => s.name === "catalog");
  assert.ok(cat);
  assert.deepEqual([cat.total, cat.done, cat.running, cat.goal, cat.milestone], [3, 1, 1, "Ship the filters", "wave 4"]);
  assert.equal(cat.held?.why, "waiting on the pricing API");
  assert.equal(cat.overdue, true, "held past its date");
  const docs = h.streams.find((s) => s.name === "docs");
  assert.equal(docs?.starved, true, "a reserved worker and nothing to do");
  assert.equal(docs?.total, 0);
  assert.ok(
    h.streams.some((s) => s.name === "general"),
    "General has open work, so it's listed",
  );

  assert.equal(h.workers.running, 3);
  assert.deepEqual(
    h.workers.byMachine.sort((x, y) => x.machine.localeCompare(y.machine)),
    [
      { machine: "local", running: 1 },
      { machine: "mac-mini", running: 2 },
    ],
  );
  assert.equal(h.workers.list[0]?.stream, "catalog");

  assert.deepEqual(h.prs.yours.map((p) => [p.key, p.why]).sort(), [
    ["acme/app#1", "approved and green: ready for you to merge"],
    ["acme/app#2", "your review is requested"],
    ["acme/app#5", "1 thing to fix, and Radar only watches it"],
  ]);
  assert.equal(h.prs.fixing, 1);
  assert.equal(h.prs.waiting, 1);
  assert.equal(h.prs.open, 5);

  assert.equal(h.machines.total, 3);
  assert.equal(h.machines.online, 2);
  assert.deepEqual(
    h.machines.offline.map((m) => m.name),
    ["gpu-box"],
  );
  assert.deepEqual(h.machines.strained, [], "no vitals recorded: nothing straining");

  assert.deepEqual(
    h.usage.today,
    { tokens: 4000, activeMs: 6 * MIN, requests: 2 },
    "today: the session's span, first request to the end of the last",
  );
  assert.equal(h.usage.week.tokens, 15_000);

  assert.deepEqual(h.broken.map((b) => b.kind).sort(), ["held", "hold-overdue", "invariant"]);
  assert.match(h.broken.find((b) => b.kind === "held")?.text ?? "", /claude\/subscription is held: a usage limit/);
  assert.equal(h.broken.find((b) => b.kind === "hold-overdue")?.href, "#/streams/catalog");

  // The same over HTTP.
  const ui = await startUi(c, { port: 0, style: "radar", token: "t0ken-for-tests-0123456789abcdef" });
  try {
    const base = new URL(ui.url).origin;
    assert.equal((await fetch(`${base}/api/home`)).status, 401);
    const cookie = ((await fetch(ui.url, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0] as string;
    const got: any = await (await fetch(`${base}/api/home`, { headers: { cookie } })).json();
    assert.equal(got.inbox.count, 1);
    assert.equal(got.streams.length, h.streams.length);
  } finally {
    ui.close();
  }
});

// Acknowledging a broken invariant (src/invariants/acks.ts): the person has seen it, so Home stops listing it; a break after
// that shows again, and every other invariant is untouched. Only the person may.
const broke = (invariant: string, what: string) => event(w.db, "conductor", "invariant_broken", null, { invariant, what });
const invariantsOnHome = (at: number) =>
  homeSummary(c, at)
    .broken.filter((b) => b.kind === "invariant")
    .map((b) => b.invariant)
    .sort();
const acks = () =>
  w.db.prepare("SELECT actor, payload FROM events WHERE kind = 'invariant_acknowledged' ORDER BY seq").all() as {
    actor: string;
    payload: string;
  }[];

test("acknowledging an invariant hides its breaks from Home until it breaks again; the others stay", () => {
  broke("only-lead-queues", "rd-1 queued by a worker");
  setClock(T0 + MIN);
  broke("only-lead-queues", "rd-2 queued by a worker");
  broke("local-stays-local", "rd-3 pushed");
  setClock(T0 + 2 * MIN);
  assert.deepEqual(invariantsOnHome(T0 + 2 * MIN), ["local-stays-local", "only-lead-queues"]);

  assert.deepEqual(acknowledgeInvariants(w.db, PERSON, [{ invariant: "only-lead-queues" }]), [
    { invariant: "only-lead-queues", through: T0 + MIN },
  ]);
  assert.deepEqual(invariantsOnHome(T0 + 2 * MIN), ["local-stays-local"], "acknowledged: gone; the other invariant stays");
  assert.deepEqual(acknowledgeInvariants(w.db, PERSON, [{ invariant: "only-lead-queues" }]), [], "already acknowledged that far");

  setClock(T0 + 3 * MIN);
  broke("only-lead-queues", "rd-4 queued by a worker");
  const h = homeSummary(c, T0 + 3 * MIN);
  const back = h.broken.find((b) => b.invariant === "only-lead-queues");
  assert.match(back?.text ?? "", /rd-4/, "a new break shows again, the new one");
  assert.equal(back?.at, T0 + 3 * MIN);

  // `through` is the break the person saw: a later one isn't covered by it.
  assert.deepEqual(acknowledgeInvariants(w.db, PERSON, [{ invariant: "only-lead-queues", through: T0 + 2 * MIN }]), [
    { invariant: "only-lead-queues", through: T0 + 2 * MIN },
  ]);
  assert.deepEqual(invariantsOnHome(T0 + 3 * MIN), ["local-stays-local", "only-lead-queues"]);

  // All: every invariant with a break not yet acknowledged, through its latest.
  assert.deepEqual(acknowledgeInvariants(w.db, "human:me via ui", "all"), [
    { invariant: "local-stays-local", through: T0 + MIN },
    { invariant: "only-lead-queues", through: T0 + 3 * MIN },
  ]);
  assert.deepEqual(invariantsOnHome(T0 + 3 * MIN), []);
  assert.throws(() => acknowledgeInvariants(w.db, PERSON, [{ invariant: "no-such-rule" }]), /no break of no-such-rule/);
  // The event log keeps every break.
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'invariant_broken'").get() as { n: number }).n, 4);
});

test("an agent can't acknowledge a broken invariant, the lead's session included; nothing is recorded", () => {
  broke("only-lead-queues", "rd-1 queued by a worker");
  for (const actor of [
    "agent:worker-rd-1",
    "agent:lead",
    "agent:reviewer",
    "human:me via lead",
    "human:me via interviewer",
    "agent:x via ui",
  ])
    assert.throws(() => acknowledgeInvariants(w.db, actor, "all"), AckError, actor);
  assert.deepEqual(acks(), []);
  assert.deepEqual(invariantsOnHome(T0), ["only-lead-queues"]);
});

test("radar eval ack records the acknowledgement as the person, and prints what it acknowledged", async () => {
  broke("only-lead-queues", "rd-1 queued by a worker");
  broke("local-stays-local", "rd-3 pushed");
  const printed: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((s: string) => {
    printed.push(s);
    return true;
  }) as typeof process.stdout.write;
  try {
    assert.equal(await runIn(evalAck, c, parse(["only-lead-queues"])), 0);
    assert.equal(await runIn(evalAck, c, parse(["--all"])), 0);
  } finally {
    process.stdout.write = write;
  }
  assert.match(printed.join(""), /Acknowledged only-lead-queues: its breaks through/);
  assert.match(printed.join(""), /Acknowledged local-stays-local/);
  assert.deepEqual(
    acks().map((e) => [e.actor, JSON.parse(e.payload).invariant]),
    [
      [PERSON, "only-lead-queues"],
      [PERSON, "local-stays-local"],
    ],
  );
  assert.throws(() => runIn(evalAck, c, parse([])), /radar eval ack <invariant>/);
  assert.throws(() => runIn(evalAck, { ...c, actor: "agent:worker-rd-1" }, parse(["--all"])), /the person's/);
});

test("the web UI's Acknowledge records the person (via ui) and Home drops the item; a UI run as an agent is refused", async () => {
  broke("only-lead-queues", "rd-1 queued by a worker");
  broke("local-stays-local", "rd-3 pushed");
  const ui = await startUi(c, { port: 0, style: "radar", token: "t0ken-for-tests-0123456789abcdef" });
  try {
    const base = new URL(ui.url).origin;
    const cookie = ((await fetch(ui.url, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0] as string;
    const post = (b: object, headers: Record<string, string> = {}) =>
      fetch(`${base}/api/invariants/ack`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json", ...headers },
        body: JSON.stringify(b),
      });
    const home: any = await (await fetch(`${base}/api/home`, { headers: { cookie } })).json();
    const item = home.broken.find((b: any) => b.invariant === "only-lead-queues");
    assert.ok(item, "an invariant's item names it");
    const r = await post({ invariant: item.invariant, through: item.at });
    assert.equal(r.status, 200);
    assert.deepEqual(((await r.json()) as any).acknowledged, [{ invariant: "only-lead-queues", through: item.at }]);
    assert.deepEqual(
      acks().map((e) => e.actor),
      ["human:me via ui"],
    );
    const after: any = await (await fetch(`${base}/api/home`, { headers: { cookie } })).json();
    assert.deepEqual(
      after.broken.filter((b: any) => b.kind === "invariant").map((b: any) => b.invariant),
      ["local-stays-local"],
    );
    assert.equal((await post({})).status, 400, "names nothing");
    assert.equal((await post({ invariant: "no-such-rule" })).status, 400);
    assert.equal((await post({ all: true }, { origin: "http://evil.test" })).status, 403, "a cross-site write");
  } finally {
    ui.close();
  }
  // A UI started by an agent speaks as that agent: refused, nothing recorded.
  const agentUi = await startUi({ ...c, actor: "agent:lead" }, { port: 0, style: "radar", token: "t0ken-for-tests-0123456789abcdef" });
  try {
    const base = new URL(agentUi.url).origin;
    const cookie = ((await fetch(agentUi.url, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0] as string;
    const r = await fetch(`${base}/api/invariants/ack`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(r.status, 403);
    assert.match(((await r.json()) as any).error, /the person's/);
  } finally {
    agentUi.close();
  }
  assert.equal(acks().length, 1);
});
