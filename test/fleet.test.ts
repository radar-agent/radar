// Fleet health and the fleet views: machine vitals (sampled here, sent with a worker machine's poll, kept to the latest
// plus a short window), a running agent's live context (from its stream, one row in place, gone on release), and the
// fleet's lanes, where a delegation is a real filing or queueing followed by a real claim.
import assert from "node:assert/strict";
import { request } from "node:https";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { tell } from "../src/conductor/tell.ts";
import { LocalWorkerApi } from "../src/conductor/worker-api.ts";
import { ClaudeHarness } from "../src/harness/claude/index.ts";
import { piParser } from "../src/harness/pi/index.ts";
import { Transcript } from "../src/harness/transcript.ts";
import { answerAsk, createAsk } from "../src/inbox/asks.ts";
import { ensureHome, homeAt } from "../src/lib/home.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setClock } from "../src/lib/time.ts";
import { NODE_PROTOCOL, RADAR_VERSION } from "../src/lib/version.ts";
import { addMachine } from "../src/machines/trust.ts";
import {
  allVitals,
  cleanVitals,
  dockerReading,
  noteDocker,
  recordVitals,
  SPARK_EVERY_MS,
  SPARK_MAX,
  sampleHubSoon,
  sampleVitals,
  type Vitals,
  vitalAlerts,
} from "../src/machines/vitals.ts";
import { assign } from "../src/node/assign.ts";
import { startHub } from "../src/node/hub.ts";
import { join_ } from "../src/node/node.ts";
import { createStream } from "../src/tasks/streams.ts";
import { claim, createTicket, release, setStatus } from "../src/tasks/tickets.ts";
import { fleet, laneOf, workerView } from "../src/ui/fleet.ts";
import { ScopeError } from "../src/ui/work.ts";
import { clearLive, LIVE_EVERY_MS, LiveTracker, liveRows, recordLive } from "../src/usage/live-context.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const GB = 1e9;
const sample = (at: number, o: Partial<Vitals> = {}): Vitals => ({
  at,
  cpu: 12.5,
  cores: 8,
  mem: { used: 8 * GB, total: 16 * GB },
  disk: { used: 300 * GB, total: 500 * GB, free: 200 * GB, min: 20 * 2 ** 30 },
  load: [1.2, 1.1, 0.9],
  uptime: 86_400,
  docker: null,
  prunes: [],
  ...o,
});

test("vitals: this machine samples itself, with its last Docker reading and prunes, at most every 20 s", () => {
  noteDocker(w.db, { used: 40 * GB, free: 30 * GB, max: 80 * GB, floor: 10 * GB, at: 1000 });
  w.db
    .prepare("INSERT INTO events (ticket, actor, kind, payload, at) VALUES (NULL, 'conductor', 'docker_pruned', ?, ?)")
    .run(JSON.stringify({ before: 90 * GB, after: 50 * GB, freed: 40 * GB }), Date.now() - 3_600_000);
  const v = sampleVitals(w.db, w.home.root, w.cfg.budget);
  assert.ok(v.mem.total > 0 && v.mem.used > 0 && v.mem.used <= v.mem.total);
  assert.ok(v.disk && v.disk.total > 0 && v.disk.free > 0);
  assert.equal(v.load.length, 3);
  assert.ok(v.uptime > 0 && v.cores > 0);
  assert.equal(v.docker?.used, 40 * GB);
  assert.equal(v.prunes.length, 1);
  assert.equal(v.prunes[0]?.freed, 40 * GB);

  const t0 = Date.now();
  sampleHubSoon(w.db, w.home.root, w.cfg.budget, t0);
  const first = allVitals(w.db).get("local");
  assert.ok(first?.sample, "sampled");
  assert.equal(first.sample.docker?.used, 40 * GB, "the Docker reading survives the sample");
  sampleHubSoon(w.db, w.home.root, w.cfg.budget, t0 + 5000);
  assert.equal(allVitals(w.db).get("local")?.sample?.at, t0, "not again within 20 s");
  sampleHubSoon(w.db, w.home.root, w.cfg.budget, t0 + 21_000);
  assert.equal(allVitals(w.db).get("local")?.sample?.at, t0 + 21_000);
  assert.equal(dockerReading(w.db)?.used, 40 * GB);
});

test("vitals: one row per machine, the latest sample in place, and a sparkline of at most an hour, a point a minute", () => {
  const t0 = 1_800_000_000_000;
  for (let i = 0; i < 400; i++) recordVitals(w.db, "box", sample(t0 + i * 20_000, { cpu: i % 100 }));
  const rows = w.db.prepare("SELECT COUNT(*) AS n FROM machine_vitals WHERE machine = 'box'").get() as { n: number };
  assert.equal(rows.n, 1, "updated in place, never appended");
  const v = allVitals(w.db).get("box");
  assert.equal(v?.sample?.at, t0 + 399 * 20_000, "the latest");
  assert.equal(v?.spark.length, SPARK_MAX, "the window is capped");
  const gaps = (v?.spark ?? []).slice(1).map((p, i) => p[0] - ((v?.spark ?? [])[i]?.[0] ?? 0));
  assert.ok(
    gaps.every((g) => g >= SPARK_EVERY_MS),
    "a point a minute at most",
  );
  const bytes = (
    w.db.prepare("SELECT LENGTH(sample) + LENGTH(spark) AS n FROM machine_vitals WHERE machine = 'box'").get() as { n: number }
  ).n;
  assert.ok(bytes < 4000, `a few KB at most (${bytes})`);
});

test("vitals: a worker machine's sample is cleaned (another machine's word), and alerts say what needs a look", () => {
  assert.equal(cleanVitals(null), null);
  assert.equal(cleanVitals({ cpu: 5 }), null, "no memory: not a sample");
  const c = cleanVitals(
    {
      cpu: 250,
      cores: 4,
      mem: { used: 99, total: 100 },
      load: [1, "x", 2],
      uptime: -5,
      prunes: Array(20).fill({ at: 5, freed: 1 }),
      docker: { used: "lots" },
      junk: "x".repeat(10),
    },
    42,
  );
  assert.ok(c);
  assert.equal(c.cpu, 100, "clamped");
  assert.deepEqual(c.load, [1, 0, 2]);
  assert.equal(c.uptime, 0);
  assert.equal(c.prunes.length, 5, "a few prunes at most");
  assert.equal(c.docker, null);
  assert.equal(c.at, 42, "stamped when it arrived");
  assert.ok(!("junk" in c));

  assert.deepEqual(vitalAlerts(sample(1)), []);
  const bad = vitalAlerts(
    sample(1, {
      cpu: 99,
      mem: { used: 99, total: 100 },
      disk: { used: 490 * GB, total: 500 * GB, free: 5 * GB, min: 20 * 2 ** 30 },
      docker: { used: 90 * GB, free: 2 * GB, max: 80 * GB, floor: 10 * GB, at: 1 },
    }),
  );
  assert.equal(bad.length, 5, bad.join("; "));
  assert.match(
    bad.join("; "),
    /CPU at 99%.*memory at 99%.*disk has 4\.7 GiB free.*Docker uses 90\.0 GB of its 80\.0 GB budget.*Docker has 2\.0 GB free/,
  );
});

test("vitals: a worker machine's poll (its heartbeat) carries its vitals, and the hub keeps the latest", async () => {
  const hub = await startHub({ db: w.db, home: w.home, log: consoleLogger("t", "off") }, { port: 0, host: "127.0.0.1" });
  try {
    const nodeHome = ensureHome(homeAt(join(w.dir, "node")));
    const { code } = addMachine(
      { db: w.db, home: w.home, cfg: { hubUrl: `https://127.0.0.1:${hub.port}`, hubPort: hub.port } },
      "human:me",
      "box",
    );
    const conf = await join_(nodeHome, code);
    const post = (body: unknown) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          new URL("/node/poll", conf.hub),
          {
            method: "POST",
            ca: conf.cert,
            checkServerIdentity: () => undefined,
            headers: { "content-type": "application/json", authorization: `Bearer ${conf.token}` },
          },
          (res) => {
            res.resume().on("end", () => resolve(res.statusCode ?? 0));
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify(body));
      });
    const poll = { version: RADAR_VERSION, protocol: NODE_PROTOCOL, running: [], waitMs: 0 };
    assert.equal(await post({ ...poll, vitals: sample(1, { cpu: 40 }) }), 200);
    assert.equal(await post({ ...poll, vitals: sample(2, { cpu: 60 }) }), 200);
    assert.equal(await post(poll), 200, "an older node sends none: nothing changes");
    const v = allVitals(w.db).get("box");
    assert.equal(v?.sample?.cpu, 60, "the latest");
    assert.ok((v?.sample?.at ?? 0) > 2, "stamped by the hub when it arrived, not the node's clock");
    assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM machine_vitals").get() as { n: number }).n, 1);
  } finally {
    hub.close();
  }
});

test("worker panel: a worker on another machine reads the same as a local one, through the hub's real calls; a tell reaches it", async () => {
  const log = consoleLogger("t", "off");
  const hub = await startHub({ db: w.db, home: w.home, log }, { port: 0, host: "127.0.0.1" });
  try {
    const nodeHome = ensureHome(homeAt(join(w.dir, "node")));
    const { code } = addMachine(
      { db: w.db, home: w.home, cfg: { hubUrl: `https://127.0.0.1:${hub.port}`, hubPort: hub.port } },
      "human:me",
      "box",
    );
    const conf = await join_(nodeHome, code);
    const post = <T>(path: string, body: unknown, run?: string) =>
      new Promise<{ status: number; data: T }>((resolve, reject) => {
        const headers: Record<string, string> = {
          "content-type": "application/json",
          authorization: `Bearer ${conf.token}`,
          ...(run ? { "x-radar-run": run, "idempotency-key": `k${Math.random()}` } : {}),
        };
        const req = request(
          new URL(path, conf.hub),
          { method: "POST", ca: conf.cert, checkServerIdentity: () => undefined, headers },
          (res) => {
            let s = "";
            res
              .setEncoding("utf8")
              .on("data", (d: string) => (s += d))
              .on("end", () => resolve({ status: res.statusCode ?? 0, data: JSON.parse(s || "{}") as T }));
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify(body));
      });
    const poll = { version: RADAR_VERSION, protocol: NODE_PROTOCOL, running: [], waitMs: 0 };
    await post("/node/poll", poll);

    // The conductor hands the ticket to box as it does any (claim, its workers row on that machine, the assignment).
    const t = createTicket(w.db, "agent:lead", {
      title: "Index the catalog's search terms by locale, without dropping the ones already stored",
    });
    const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, 600_000);
    w.db
      .prepare("INSERT INTO workers (ticket, epoch, cwd, started_at, route, account, machine) VALUES (?,?,?,?,?,?,?)")
      .run(t.id, epoch, "box:", Date.now(), "claude/subscription/opus@high", "claude/subscription", "box");
    assign({ db: w.db, log }, t, epoch, "box");
    // The node's poll picks it up, with the run's own token.
    const got = await post<{ work: { ticket: { id: string }; epoch: number; token: string }[] }>("/node/poll", poll);
    const job = got.data.work.find((x) => x.ticket.id === t.id);
    assert.ok(job, "picked up by box");
    // Its agent works there: the node ships its output lines, a step its hook saw, and its live context.
    assert.equal(
      (await post("/run/output", { lines: ["Reading src/search/index.ts", "Running the locale tests"] }, job.token)).status,
      200,
    );
    assert.equal(
      (
        await post(
          "/run/events",
          { events: [{ kind: "tool_call", payload: { sig: "s1", what: "pnpm test search", kind: "ok", at: Date.now() } }] },
          job.token,
        )
      ).status,
      200,
    );
    assert.equal(
      (await post("/run/live", { context: 210_000, requests: 14, tokens: 2_000_000, model: "claude-opus-5-5", at: Date.now() }, job.token))
        .status,
      200,
    );

    const v = workerView({ db: w.db, home: w.home }, t.id);
    assert.equal(v.machine, "box");
    assert.equal(v.machineOnline, true, "it polled a moment ago");
    assert.equal(v.running, true);
    assert.deepEqual(v.output, ["Reading src/search/index.ts", "Running the locale tests"], "the hub kept what the node shipped");
    assert.deepEqual(v.config, { harness: "claude", connection: "subscription", model: "opus", effort: "high" });
    assert.equal(v.context?.tokens, 210_000);
    assert.equal(v.context?.live, true);
    assert.equal(v.context?.window, 1_000_000);
    assert.equal(v.lastStep?.what, "pnpm test search");
    assert.equal(v.pr, null);

    // The person tells it something from the panel; the node's hook asks the hub for messages and gets it, once.
    tell(w.db, "human:me", t.id, "The legacy terms are in a separate table.");
    assert.equal(workerView({ db: w.db, home: w.home }, t.id).told.at(-1)?.delivered_at, null, "on its way");
    const m = await post<{ text: string | null }>("/run/messages", {}, job.token);
    assert.match(m.data.text ?? "", /legacy terms are in a separate table/);
    assert.equal((await post<{ text: string | null }>("/run/messages", {}, job.token)).data.text, null, "delivered once");
    assert.ok(workerView({ db: w.db, home: w.home }, t.id).told.at(-1)?.delivered_at, "read");
    // Another machine's token can't speak for this run.
    assert.equal((await post("/run/output", { lines: ["x"] }, "not-a-token")).status, 403);
  } finally {
    hub.close();
  }
});

test("live context: the stream's requests, counted once each; sent at most every few seconds", () => {
  // Claude Code's stream-json: one assistant event per block, each with the request's usage; a subagent's has a parent.
  const parse = new ClaudeHarness(w.cfg).streamCommand({
    role: "coder",
    system: "s",
    prompt: "p",
    cwd: w.dir,
    tools: [],
    tier: "standard",
    scratchDir: w.dir,
  } as never).parse;
  const usage = { input_tokens: 3, cache_read_input_tokens: 41_000, cache_creation_input_tokens: 2000, output_tokens: 1 };
  const a = parse(
    JSON.stringify({
      type: "assistant",
      parent_tool_use_id: null,
      message: { id: "msg_1", usage, content: [{ type: "text", text: "Looking" }] },
    }),
  );
  const b = parse(
    JSON.stringify({
      type: "assistant",
      parent_tool_use_id: null,
      message: { id: "msg_1", usage, content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] },
    }),
  );
  const sub = parse(
    JSON.stringify({
      type: "assistant",
      parent_tool_use_id: "t9",
      message: { id: "msg_s", usage: { ...usage, cache_read_input_tokens: 900 }, content: [] },
    }),
  );
  const c = parse(
    JSON.stringify({
      type: "assistant",
      parent_tool_use_id: null,
      message: { id: "msg_2", usage: { ...usage, cache_read_input_tokens: 50_000 }, content: [] },
    }),
  );
  assert.deepEqual(a?.context, { tokens: 43_003, id: "msg_1" });
  assert.equal(sub?.context, undefined, "a subagent's request isn't the worker's context");
  const tr = new LiveTracker();
  for (const ev of [a, b, sub, c]) tr.see(ev, "claude-opus-5-5");
  const s1 = tr.take(10_000);
  assert.equal(s1?.context, 52_003, "the latest request's");
  assert.equal(s1?.requests, 2, "msg_1 once, msg_2 once");
  assert.equal(s1?.tokens, 43_003 + 52_003);
  assert.equal(s1?.model, "claude-opus-5-5");
  assert.equal(tr.take(10_000 + LIVE_EVERY_MS), null, "nothing new: nothing to send");
  tr.see({ context: { tokens: 60_000, id: "msg_3" } }, null);
  assert.equal(tr.take(10_000 + 1000), null, "too soon");
  assert.equal(tr.take(10_000 + LIVE_EVERY_MS)?.context, 60_000);

  // pi: each assistant message's usage.
  const pi = piParser(new Transcript());
  const ev = pi(
    JSON.stringify({
      type: "message_end",
      message: { role: "assistant", content: "ok", usage: { input: 10, cacheRead: 500, cacheWrite: 20, output: 5 }, model: "qwen" },
    }),
  );
  assert.deepEqual(ev?.context, { tokens: 530, id: null });
});

test("live context: one row per running agent, updated in place, fenced by its epoch, and gone when the run is released", async () => {
  const t = createTicket(w.db, "agent:lead", { title: "Faceted search on the new index" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, 600_000);
  const api = new LocalWorkerApi({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("test", "off") }, t.id, epoch);
  await api.live({ context: 40_000, requests: 3, tokens: 100_000, model: "claude-opus-5-5", at: 1 });
  await api.live({ context: 55_000, requests: 4, tokens: 155_000, model: null, at: 2 });
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM live_context").get() as { n: number }).n, 1);
  const row = liveRows(w.db).get(t.id);
  assert.equal(row?.context, 55_000);
  assert.equal(row?.requests, 4);
  assert.equal(row?.model, "claude-opus-5-5", "a snapshot without a model keeps the one it had");
  assert.equal(recordLive(w.db, t.id, epoch + 1, { context: 1 }), false, "another epoch's run changes nothing");
  assert.equal(liveRows(w.db).get(t.id)?.context, 55_000);

  release(w.db, `agent:worker-${t.id}`, t.id, epoch, { to: "review" });
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM live_context").get() as { n: number }).n, 0, "released: the row goes");
  assert.equal(recordLive(w.db, t.id, epoch, { context: 9 }), false, "a late update after release doesn't bring it back");
  clearLive(w.db, t.id);
  assert.equal(liveRows(w.db).size, 0);
});

test("fleet: lanes for you, Radar and each worker; delegations only where Radar filed or queued and a worker then claimed", () => {
  createStream(w.db, "human:me", 4, "catalog", { reserve: 1 });
  // Radar files one; the person files one into the backlog and Radar queues it later; one more is claimed with nothing
  // filed or queued in the window before it (created long ago).
  const old = Date.now() - 3 * 86_400_000;
  const a = createTicket(w.db, "agent:lead", { title: "Search results keep their filters in the URL", labels: ["stream:catalog"] });
  const b = createTicket(w.db, "human:me", { title: "Price slider announces its range", labels: ["stream:catalog"], status: "backlog" });
  setClock(old);
  const c = createTicket(w.db, "human:me", { title: "Rebase the catalog trunk" });
  setClock(null);
  setStatus(w.db, "human:me via lead", b.id, "todo");
  const ca = claim(w.db, "conductor", a.id, `worker-${a.id}`, 600_000);
  const cb = claim(w.db, "conductor", b.id, `worker-${b.id}`, 600_000);
  const cc = claim(w.db, "conductor", c.id, `worker-${c.id}`, 600_000);
  for (const [id, e] of [
    [a.id, ca.epoch],
    [b.id, cb.epoch],
    [c.id, cc.epoch],
  ] as const)
    w.db
      .prepare("INSERT INTO workers (ticket, epoch, cwd, started_at, route, machine) VALUES (?,?,?,?,?,?)")
      .run(id, e, "/x", Date.now() - 60_000, "claude/subscription/opus@high", "local");
  // Messages: the worker asks Radar, Radar answers and tells it something; the worker hands back.
  const q = createAsk(w.db, `agent:worker-${a.id}`, { ticket: a.id, question: "Keep the old ?q= links working?" });
  answerAsk(w.db, "agent:lead", q.id, { text: "Yes, redirect them." });
  tell(w.db, "agent:lead", b.id, "The slider is in packages/ui, not the app.");
  recordLive(w.db, b.id, cb.epoch, { context: 120_000, requests: 9, tokens: 600_000, model: "claude-opus-5-5" });
  release(w.db, `agent:worker-${a.id}`, a.id, ca.epoch, { to: "review" });

  const f = fleet(w.db);
  assert.equal(laneOf("agent:lead"), "radar");
  assert.equal(laneOf("human:me via lead"), "radar", "the lead, however its command is recorded");
  assert.equal(laneOf("human:me"), "you");
  assert.equal(laneOf(`agent:worker-${a.id}`), `worker-${a.id}`);

  const d = f.delegations.map((x) => `${x.from}:${x.kind}>${x.to}`).sort();
  assert.deepEqual(d, [`radar:filed>worker-${a.id}`, `radar:queued>worker-${b.id}`].sort(), "c had no filing in the window: no arrow");
  for (const x of f.delegations) {
    const from = f.events.find((e) => e.seq === x.fromSeq);
    const to = f.events.find((e) => e.seq === x.toSeq);
    assert.ok(from && to, "both ends are recorded events");
    assert.equal(to.kind, "claimed");
    assert.ok(from.seq < to.seq);
  }
  const kinds = (lane: string) => f.events.filter((e) => e.lane === lane).map((e) => e.kind);
  assert.deepEqual(kinds(`worker-${a.id}`), ["claimed", "asked", "released"]);
  assert.deepEqual(kinds("radar"), ["filed", "queued", "answered", "told"]);
  assert.deepEqual(kinds("you"), ["filed"], "the person filed b into the backlog");
  assert.equal(f.events.find((e) => e.kind === "asked")?.to, "radar", "a worker's ask goes to Radar first");

  const agent = f.agents.find((x) => x.ticket === b.id);
  assert.equal(agent?.running, true);
  assert.equal(agent?.live, true);
  assert.equal(agent?.context, 120_000);
  assert.equal(agent?.window, 1_000_000, "opus's window, from the harness's catalog");
  assert.equal(agent?.steps, 9);
  assert.equal(f.tiles.running, 2, "b and c");
  assert.equal(f.agents.find((x) => x.ticket === c.id)?.live, false, "c's stream hasn't said anything yet");
  assert.equal(f.tiles.agents, 3);
  assert.equal(f.tiles.messages, 3, "an ask, an answer, a tell");
  assert.equal(f.radar.filed, 1);
  assert.equal(f.radar.queued, 1);
  assert.equal(f.radar.state, "working");
  assert.equal(f.items[0]?.id, a.id, "what waits on you (a's review) sorts first");
  assert.equal(f.items[0]?.waitsOn, "you");

  const s = fleet(w.db, { stream: "catalog" });
  assert.deepEqual(s.agents.map((x) => x.ticket).sort(), [a.id, b.id].sort(), "the stream's own workers");
  assert.ok(s.events.every((e) => e.ticket === a.id || e.ticket === b.id));
  assert.equal(
    fleet(w.db, { stream: "general" })
      .agents.map((x) => x.ticket)
      .join(),
    c.id,
  );
  assert.throws(() => fleet(w.db, { stream: "nope" }), ScopeError);
  assert.equal(fleet(w.db, { range: "6h", now: Date.now() + 7 * 3_600_000 }).events.length, 0, "nothing in a window that's past it");
});
