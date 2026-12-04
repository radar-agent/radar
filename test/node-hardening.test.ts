// Worker machines, hardened (docs/plans/machines.md, section 0): what stands between "worked between two homes on one
// Mac" and "safe to leave running on a second computer". Each test names the failure it guards against.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runSpendLimit } from "../src/conductor/conductor.ts";
import { finishRun, hookRound, runAgent } from "../src/conductor/worker.ts";
import type { RunEnd, StartInfo, WorkerApi } from "../src/conductor/worker-api.ts";
import { inboxItems } from "../src/inbox/inbox.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { ensureHome, homeAt } from "../src/lib/home.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { nowMs } from "../src/lib/time.ts";
import { NODE_PROTOCOL, RADAR_VERSION } from "../src/lib/version.ts";
import { listMachines, noteMachineChanges, placeTicket, setMachineRepo } from "../src/machines/machines.ts";
import { addMachine } from "../src/machines/trust.ts";
import { assign, pickUp, pushableRefs, salvageRef, stale } from "../src/node/assign.ts";
import { startHub, versionMismatch } from "../src/node/hub.ts";
import { join_, type NodeConf, pruneNodeLogs, salvageLater, sweepRuns } from "../src/node/node.ts";
import { addRepo } from "../src/pool/pool.ts";
import { claim, createTicket, getTicket, release, setStatus } from "../src/tasks/tickets.ts";
import { NO_BUDGET, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());
const log = consoleLogger("t", "off");

/** A POST to the hub as a joined machine, trusting only its certificate. */
function post(conf: NodeConf, path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  const url = new URL(path, conf.hub);
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        ca: conf.cert,
        checkServerIdentity: () => undefined,
        headers: { "content-type": "application/json", authorization: `Bearer ${conf.token}` },
      },
      (res) => {
        let text = "";
        res
          .setEncoding("utf8")
          .on("data", (d: string) => (text += d))
          .on("end", () => resolve({ status: res.statusCode ?? 0, data: JSON.parse(text || "{}") as Record<string, unknown> }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

async function joinedNode(): Promise<{ conf: NodeConf; close: () => void }> {
  const hub = await startHub({ db: w.db, home: w.home, log }, { port: 0, host: "127.0.0.1" });
  const nodeHome = ensureHome(homeAt(join(w.dir, "node")));
  const { code } = addMachine(
    { db: w.db, home: w.home, cfg: { hubUrl: `https://127.0.0.1:${hub.port}`, hubPort: hub.port } },
    "human:me",
    "box",
  );
  return { conf: await join_(nodeHome, code), close: hub.close };
}

test("a node on another version of Radar gets no work, says why, and the lead hears once", async () => {
  // The guardrails are code: a node on an older Radar would quietly apply older rules.
  assert.equal(versionMismatch({ version: RADAR_VERSION, protocol: NODE_PROTOCOL }), null);
  assert.match(versionMismatch({ version: "0.0.1", protocol: NODE_PROTOCOL }) ?? "", /runs Radar 0\.0\.1, the hub/);
  assert.match(versionMismatch({}) ?? "", /an older version/, "a node from before the check sends no version");

  const { conf, close } = await joinedNode();
  try {
    const t = createTicket(w.db, "human:me", { title: "Waiting for box" });
    const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
    assign({ db: w.db, log }, getTicket(w.db, t.id)!, epoch, "box");
    for (let i = 0; i < 2; i++) {
      const r = await post(conf, "/node/poll", { version: "0.0.1", protocol: NODE_PROTOCOL, running: [], waitMs: 0 });
      assert.equal(r.status, 200);
      assert.deepEqual(r.data.work, [], "no work, though some is waiting for it");
      assert.match(String(r.data.refused), /0\.0\.1/);
    }
    const box = listMachines(w.db).find((m) => m.name === "box")!;
    assert.match(box.refused ?? "", /update it/);
    assert.equal(placeTicket([box], { labels: [] }, new Map(), 4).machine, null, "placement passes it over");
    const news = leadEvents(w.db, 0).items.filter((i) => /gets no work/.test(i.text));
    assert.equal(news.length, 1, "said once, not every poll");

    const ok = await post(conf, "/node/poll", { version: RADAR_VERSION, protocol: NODE_PROTOCOL, running: [], waitMs: 0 });
    assert.equal((ok.data.work as unknown[]).length, 1, "on the hub's version, it gets the work");
    assert.equal(listMachines(w.db).find((m) => m.name === "box")!.refused, null);
  } finally {
    close();
  }
});

/** A run's start, as the hub would compile it, for a stand-in agent. */
const startInfo = (id: string): StartInfo => ({
  ticket: getTicket(w.db, id)!,
  role: "coder",
  banner: "",
  system: "",
  prompt: "go",
  tokens: 0,
  rules: 0,
  tools: [],
  tier: "frontier",
  route: "claude/subscription/opus",
  effort: null,
  level: { risk: "standard", effort: "medium" },
  env: {},
  secrets: {},
  roleFile: null,
});

/** A worker API whose heartbeats fail as `beat` says, recording how the run ended. */
function fakeApi(id: string, beat: () => Promise<"ok">): WorkerApi & { ends: (RunEnd & { quick: boolean })[] } {
  const ends: (RunEnd & { quick: boolean })[] = [];
  return {
    ticket: id,
    epoch: 1,
    ends,
    start: async () => startInfo(id),
    heartbeat: beat,
    output: async () => {},
    events: async () => {},
    usage: async () => {},
    ended: async (e) => ({ quick: false, code: e.code }),
    finish: async (e) => void ends.push(e),
  };
}

test("a node cut off from the hub stops its agent once the lease would have lapsed: never two runs of one ticket", {
  timeout: 30_000,
}, async () => {
  const t = createTicket(w.db, "human:me", { title: "Long run" });
  const saved = process.env.RADAR_WORKER_COMMAND;
  process.env.RADAR_WORKER_COMMAND = JSON.stringify(["sh", "-c", "sleep 20"]);
  try {
    const api = fakeApi(t.id, async () => {
      throw new Error("the hub didn't answer");
    });
    const t0 = nowMs();
    await runAgent({ db: w.db, home: w.home, log, cfg: { ...w.cfg, leaseMs: 1500, heartbeatMs: 300 } }, api, {
      slot: null,
      draftPath: join(w.dir, "d.md"),
      remote: true,
    });
    assert.ok(nowMs() - t0 < 10_000, "stopped long before the agent would have finished");
    assert.equal(api.ends[0]?.stopKind, "cut-off");
    assert.match(api.ends[0]?.stopped ?? "", /couldn't reach the hub for longer than its lease/);
  } finally {
    if (saved === undefined) delete process.env.RADAR_WORKER_COMMAND;
    else process.env.RADAR_WORKER_COMMAND = saved;
  }
});

test("a run on the hub itself never fences itself: its heartbeats can't be cut off", { timeout: 30_000 }, async () => {
  const t = createTicket(w.db, "human:me", { title: "Local run" });
  const saved = process.env.RADAR_WORKER_COMMAND;
  process.env.RADAR_WORKER_COMMAND = JSON.stringify(["sh", "-c", "sleep 2"]);
  try {
    const api = fakeApi(t.id, async () => {
      throw new Error("database busy");
    });
    await runAgent({ db: w.db, home: w.home, log, cfg: { ...w.cfg, leaseMs: 600, heartbeatMs: 200 } }, api, {
      slot: null,
      draftPath: join(w.dir, "d.md"),
    });
    assert.equal(api.ends[0]?.stopped, null);
  } finally {
    if (saved === undefined) delete process.env.RADAR_WORKER_COMMAND;
    else process.env.RADAR_WORKER_COMMAND = saved;
  }
});

test("a run whose daemon died stops itself: a kill -9 of radar node run leaves no agent running unsupervised", {
  timeout: 30_000,
}, async () => {
  const t = createTicket(w.db, "human:me", { title: "Orphan" });
  const saved = process.env.RADAR_WORKER_COMMAND;
  process.env.RADAR_WORKER_COMMAND = JSON.stringify(["sh", "-c", "sleep 20"]);
  try {
    const api = fakeApi(t.id, async () => "ok");
    let dead = false;
    setTimeout(() => (dead = true), 500);
    const t0 = nowMs();
    await runAgent(
      { db: w.db, home: w.home, log, cfg: { ...w.cfg, heartbeatMs: 200, leaseMs: 60_000 } },
      api,
      { slot: null, draftPath: join(w.dir, "d.md"), remote: true },
      {
        check: () => (dead ? "this machine's daemon (radar node run) stopped" : null),
      },
    );
    assert.ok(nowMs() - t0 < 10_000);
    assert.equal(api.ends[0]?.stopKind, "cut-off");
  } finally {
    if (saved === undefined) delete process.env.RADAR_WORKER_COMMAND;
    else process.env.RADAR_WORKER_COMMAND = saved;
  }
});

test("a daemon starting up stops the runs an earlier one left behind, and queues their work for salvage", async () => {
  const nodeHome = ensureHome(homeAt(join(w.dir, "node")));
  const dir = join(nodeHome.root, "node-runs");
  mkdirSync(dir, { recursive: true });
  const orphan = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  const t = createTicket(w.db, "human:me", { title: "Left behind" });
  writeFileSync(
    join(dir, `${t.id}-3.json`),
    JSON.stringify({ ticket: { ...t, branch: "radar/x" }, epoch: 3, token: "x", route: null, spendLimit: null, repo: { name: "clone" } }),
  );
  writeFileSync(join(dir, `${t.id}-3.pid`), String(orphan.pid));
  const exited = new Promise((r) => orphan.on("exit", r));
  const { openDb } = await import("../src/data/db.ts");
  const db = openDb(nodeHome.db);
  try {
    assert.equal(sweepRuns({ home: nodeHome, log, db, cfg: w.cfg }), 1);
    await exited; // its whole process group was stopped
    assert.ok(!existsSync(join(dir, `${t.id}-3.json`)) && !existsSync(join(dir, `${t.id}-3.pid`)));
    const s = JSON.parse(readFileSync(join(dir, `${t.id}-3.salvage`), "utf8")) as { branch: string; repo: string };
    assert.deepEqual([s.repo, s.branch], ["clone", "radar/x"]);
  } finally {
    db.close();
  }
});

test("a node keeps its logs nodeLogDays, but never drops work that hasn't reached the hub", () => {
  const nodeHome = ensureHome(homeAt(join(w.dir, "node")));
  mkdirSync(join(nodeHome.logs, "workers"), { recursive: true });
  const old = join(nodeHome.logs, "workers", "rd-1-1.node.log");
  const fresh = join(nodeHome.logs, "workers", "rd-2-1.node.log");
  writeFileSync(old, "x");
  writeFileSync(fresh, "y");
  salvageLater(nodeHome, { ticket: "rd-3", epoch: 1, repo: "clone", branch: "b", why: "cut off" });
  const longAgo = (nowMs() - 20 * 86_400_000) / 1000;
  utimesSync(old, longAgo, longAgo);
  utimesSync(join(nodeHome.root, "node-runs", "rd-3-1.salvage"), longAgo, longAgo);
  assert.equal(pruneNodeLogs(nodeHome, 14), 1);
  assert.ok(!existsSync(old) && existsSync(fresh) && existsSync(join(nodeHome.root, "node-runs", "rd-3-1.salvage")));
});

test("a machine may push its tickets' branches and its own runs' salvage refs, nothing else", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "human:me", { title: "On box", repo: "clone" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  w.db.prepare("INSERT INTO workers (ticket, epoch, cwd, started_at, machine) VALUES (?, ?, 'box:', ?, 'box')").run(t.id, epoch, nowMs());
  const refs = pushableRefs(w.db, "box");
  assert.ok(refs.includes(`refs/heads/${getTicket(w.db, t.id)?.branch}`));
  assert.ok(refs.includes(salvageRef(t.id, epoch)));
  assert.deepEqual(pushableRefs(w.db, "other"), []);
});

test("the lead hears a worker machine go offline (with its runs) and come back, once each", () => {
  const now = nowMs();
  w.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, labels, notes, created_at, updated_at, token_hash, last_seen) VALUES ('box', 'node', 1, '[]', '', ?, ?, 'h', ?)",
    )
    .run(now, now, now);
  noteMachineChanges(w.db, now);
  noteMachineChanges(w.db, now + 1000);
  assert.equal(leadEvents(w.db, 0).items.length, 0, "its first poll after joining isn't news");
  const t = createTicket(w.db, "human:me", { title: "Running on box" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  w.db.prepare("INSERT INTO workers (ticket, epoch, cwd, started_at, machine) VALUES (?, ?, 'box:', ?, 'box')").run(t.id, epoch, now);
  noteMachineChanges(w.db, now + 5 * 60_000);
  noteMachineChanges(w.db, now + 6 * 60_000);
  w.db.prepare("UPDATE machines SET last_seen = ? WHERE name = 'box'").run(now + 7 * 60_000);
  noteMachineChanges(w.db, now + 7 * 60_000);
  const items = leadEvents(w.db, 0).items.map((i) => i.text);
  assert.equal(items.length, 2);
  assert.match(items[0] ?? "", new RegExp(`box went offline.*${t.id}`));
  assert.match(items[1] ?? "", /box is back online/);
});

test("placement tries the machine that ran a ticket last: its checkout and install are warm", () => {
  const ms = listMachines(w.db);
  const now = nowMs();
  w.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, labels, notes, created_at, updated_at, token_hash, last_seen) VALUES ('box', 'node', 1, '[]', '', ?, ?, 'h', ?)",
    )
    .run(now, now, now);
  const all = listMachines(w.db);
  assert.equal(placeTicket(all, { labels: [] }, new Map(), 4).machine?.name, "local");
  assert.equal(placeTicket(all, { labels: [], last_machine: "box" }, new Map(), 4).machine?.name, "box");
  assert.equal(
    placeTicket(all, { labels: [], last_machine: "box" }, new Map([["box", 4]]), 4).machine?.name,
    "local",
    "full: anywhere else",
  );
  assert.equal(ms.length, 1);
});

test("a machine's pool size per repo and a run's spending limit go out with its assignment", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const now = nowMs();
  w.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, labels, notes, created_at, updated_at, token_hash, last_seen) VALUES ('box', 'node', 1, '[]', '', ?, ?, 'h', ?)",
    )
    .run(now, now, now);
  setMachineRepo(w.db, "human:me", "box", "clone", { pool_size: 3 });
  assert.throws(() => setMachineRepo(w.db, "human:me", "local", "clone", { pool_size: 3 }), /this machine/);
  assert.throws(() => setMachineRepo(w.db, "human:me", "box", "nope", { pool_size: 3 }), /no repo nope/);

  // $10 a day on pi/openrouter, $4 spent, one other run on it now: this run may spend $3.
  const cfg = {
    ...w.cfg,
    catalog: { connections: { "pi/openrouter": { budgets: [{ window: "day" as const, usd: 10, action: "hold" as const }] } } },
  };
  w.db
    .prepare(
      "INSERT INTO usage (harness, role, ticket, input, output, cache_read, cache_write, cost_usd, ms, at, connection) VALUES ('pi', 'coder', NULL, 0, 0, 0, 0, 4, 0, ?, 'pi/openrouter')",
    )
    .run(now);
  const other = createTicket(w.db, "human:me", { title: "Other" });
  const o = claim(w.db, "conductor", other.id, `worker-${other.id}`, w.cfg.leaseMs);
  w.db
    .prepare("INSERT INTO workers (ticket, epoch, cwd, started_at, machine, account) VALUES (?, ?, '', ?, 'local', 'pi:openrouter')")
    .run(other.id, o.epoch, now);
  assert.equal(runSpendLimit({ db: w.db, cfg: cfg as never }, "pi/openrouter", now), 6);
  assert.equal(runSpendLimit({ db: w.db, cfg: w.cfg }, "pi/openrouter", now), null, "no cap, no limit");

  const t = createTicket(w.db, "human:me", { title: "For box", repo: "clone" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  assign({ db: w.db, log }, getTicket(w.db, t.id)!, epoch, "box", 3);
  const [a] = pickUp(w.db, "box");
  assert.equal(a?.spendLimit, 3);
  assert.equal(a?.repo?.machinePool, 3);
});

test("a run stopped at its spending limit goes back without spending an attempt", () => {
  const t = createTicket(w.db, "human:me", { title: "Spendy" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  const end: RunEnd & { quick: boolean } = {
    code: 143,
    why: "",
    harnessError: "",
    stopped: "it reached its spending limit of $3.00",
    stopKind: "spend",
    lastWords: "",
    steps: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 3 },
    model: null,
    ms: 60_000,
    cwd: null,
    quick: false,
  };
  finishRun({ db: w.db, home: w.home, cfg: { ...w.cfg, budget: NO_BUDGET }, log }, t.id, epoch, end);
  const after = getTicket(w.db, t.id)!;
  assert.equal(after.status, "todo");
  assert.equal(after.attempts, 0);
  assert.match(after.handoff, /spending limit/);
});

test("the repo's pre-push hook refusing the push goes back to the worker with its output, twice, then to the person", () => {
  const t = createTicket(w.db, "human:me", { title: "Hooked" });
  const why = "push of radar/x stopped by the repo's pre-push hook (everything it printed: /tmp/p.log):\nsrc/a.ts(3,1): error TS2304";
  const c = { db: w.db, home: w.home, cfg: { ...w.cfg, budget: NO_BUDGET }, log };
  for (const n of [1, 2]) {
    const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
    assert.equal(hookRound(c, t.id, epoch, "did it", why, "clone"), true);
    const after = getTicket(w.db, t.id)!;
    assert.equal(after.status, "todo");
    assert.match(after.handoff, new RegExp(`try ${n} of 2[\\s\\S]*TS2304`));
  }
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  assert.equal(hookRound(c, t.id, epoch, "did it", why, "clone"), false, "the third time it's the person's");
  assert.equal(hookRound(c, t.id, epoch, "did it", "push of radar/x refused by the remote", "clone"), false, "only the hook's refusals");
});

test("a run whose worker handed the ticket back is left to wrap up; one cancelled or claimed again is stopped", () => {
  const policy = { maxAttempts: 3, retryBaseMs: 1000 };
  const t = createTicket(w.db, "human:me", { title: "Handed back" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  assert.deepEqual(stale(w.db, [{ ticket: t.id, epoch }]), [], "running");
  release(w.db, `agent:worker-${t.id}`, t.id, epoch, { to: "review" }, policy);
  assert.deepEqual(stale(w.db, [{ ticket: t.id, epoch }]), [], "its own hand-back: it's still reporting its end");
  assert.equal(stale(w.db, [{ ticket: t.id, epoch }], nowMs() + 11 * 60_000).length, 1, "but not forever");

  const u = createTicket(w.db, "human:me", { title: "Cancelled" });
  const c = claim(w.db, "conductor", u.id, `worker-${u.id}`, w.cfg.leaseMs);
  release(w.db, "human:me", u.id, c.epoch, { to: "cancelled" }, policy);
  assert.equal(stale(w.db, [{ ticket: u.id, epoch: c.epoch }]).length, 1, "cancelled by the person: stop now");

  const v = createTicket(w.db, "human:me", { title: "Claimed again" });
  const first = claim(w.db, "conductor", v.id, `worker-${v.id}`, w.cfg.leaseMs);
  release(w.db, `agent:worker-${v.id}`, v.id, first.epoch, { to: "todo" }, policy);
  setStatus(w.db, "human:me", v.id, "todo");
  claim(w.db, "conductor", v.id, `worker-${v.id}`, w.cfg.leaseMs);
  assert.equal(stale(w.db, [{ ticket: v.id, epoch: first.epoch }]).length, 1, "another run holds it now");
});

test("the person sees a worker machine offline in the inbox until it's back; dismissing one outage doesn't hide the next", () => {
  const now = nowMs();
  w.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, labels, notes, created_at, updated_at, token_hash, last_seen) VALUES ('box', 'node', 1, '[]', '', ?, ?, 'h', ?)",
    )
    .run(now, now, now - 10 * 60_000);
  const ctx = { db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor: "human:me" } as never;
  const offline = () => inboxItems(ctx).filter((i) => i.kind === "machine");
  w.db.prepare("UPDATE machines SET noted_online = 1 WHERE name = 'box'").run();
  noteMachineChanges(w.db, now);
  assert.deepEqual(
    offline().map((i) => i.title),
    ["box is offline"],
  );
  const item = offline()[0];
  assert.match(item?.detail ?? "", /radar node/);
  assert.match(item?.actions[0]?.run(ctx) ?? "", /dismissed/);
  assert.equal(offline().length, 0, "dismissed");
  // Back, then offline again: a new outage shows.
  w.db.prepare("UPDATE machines SET last_seen = ? WHERE name = 'box'").run(now);
  noteMachineChanges(w.db, now);
  assert.equal(offline().length, 0, "back: nothing to show");
  noteMachineChanges(w.db, now + 5 * 60_000);
  assert.equal(offline().length, 1, "the next outage shows again");
});
