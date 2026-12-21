// Machines: where workers run, decided by each machine's switch, worker cap and labels.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { afterEach, test } from "node:test";
import { capsLine } from "../src/context/situation.ts";
import { withNodeServers } from "../src/harness/models-view.ts";
import { parseRoute } from "../src/harness/routes.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { RADAR_VERSION } from "../src/lib/version.ts";
import {
  getMachine,
  listMachines,
  needsOf,
  nodeCanRun,
  nodeModels,
  noWork,
  patchMachine,
  placeTicket,
  workerCaps,
} from "../src/machines/machines.ts";
import { startHub } from "../src/node/hub.ts";
import { createTicket, patchTicket } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

let sim: Sim;
afterEach(() => {
  sim?.close();
  sim = undefined as never; // a test with no simulation of its own mustn't close the last one again
});

test("this machine is `local`, made with what's detected; its settings are checked", () => {
  sim = new Sim({ start: "2026-11-30T20:00:00Z" });
  const [m] = listMachines(sim.db);
  assert.equal(m?.name, "local");
  assert.ok((m?.cpus ?? 0) > 0 && (m?.ram_gb ?? 0) > 0, "CPUs and memory detected");
  assert.throws(() => patchMachine(sim.db, "human:me", "local", { max_workers: -1 }), /0\.\.64/);
  assert.throws(() => patchMachine(sim.db, "human:me", "local", { labels: ["GPU box"] }), /short lowercase/);
  assert.throws(() => patchMachine(sim.db, "human:me", "nope", { enabled: false }), /no machine nope/);
  assert.deepEqual(patchMachine(sim.db, "human:me", "local", { labels: ["docker"], max_workers: 2 }).labels, ["docker"]);
  assert.deepEqual(needsOf({ labels: ["pr", "needs:gpu", "needs:docker"] }), ["gpu", "docker"]);
});

test("placement: a machine that's off, full, or missing what a ticket needs takes nothing", () => {
  sim = new Sim({ start: "2026-11-30T20:00:00Z" });
  const local = getMachine(sim.db, "local") as NonNullable<ReturnType<typeof getMachine>>;
  const none = new Map<string, number>();
  assert.equal(placeTicket([local], { labels: [] }, none, 3).machine?.name, "local");
  assert.match(String((placeTicket([{ ...local, enabled: false }], { labels: [] }, none, 3) as { why: string }).why), /switched off/);
  assert.match(String((placeTicket([local], { labels: ["needs:gpu"] }, none, 3) as { why: string }).why), /doesn't have gpu/);
  assert.match(
    String((placeTicket([{ ...local, max_workers: 1 }], { labels: [] }, new Map([["local", 1]]), 3) as { why: string }).why),
    /running its 1 worker/,
  );
});

test("a worker machine runs only a configuration it has set up, unless the hub supplies the key", () => {
  const box = {
    name: "box",
    harnesses: ["pi", "claude"],
    connections: {
      "pi/openrouter": { ready: true, why: null, custom: false },
      "pi/ollama": { ready: true, why: null, custom: true, models: ["qwen3-coder:30b"] },
      "pi/anthropic": { ready: false, why: "no key", custom: false },
      "claude/subscription": { ready: false, why: "not logged in: run claude, then /login", custom: false },
    },
  };
  const can = (r: string) => nodeCanRun(box, parseRoute(r));
  assert.equal(can("pi/openrouter/deepseek/deepseek-v3.2"), null);
  assert.equal(can("pi/ollama/qwen3-coder:30b"), null, "its server has the model");
  assert.match(String(can("pi/ollama/llama4:70b")), /box's ollama server doesn't have llama4:70b/);
  assert.match(String(can("pi/lmstudio/x")), /hasn't said it has pi\/lmstudio/, "a server only the hub has");
  assert.match(String(can("pi/anthropic/claude-opus-5-5")), /isn't set up on box \(no key\)/);
  assert.match(String(can("claude/subscription/opus")), /not logged in/, "a subscription is that machine's own login");
  assert.equal(can("claude/api/opus"), null, "the hub sends the API key with each run");
  assert.match(String(can("codex/subscription/gpt-6.2-sol")), /Codex isn't installed on box/);
  assert.equal(nodeCanRun({ ...box, harnesses: null }, parseRoute("codex/subscription/x")), null, "this machine is judged by the registry");
});

test("the conductor follows it: the machine's cap, its switch, and what tickets need", async () => {
  sim = new Sim({ start: "2026-11-30T20:00:00Z", maxWorkers: 3 });
  patchMachine(sim.db, "human:me", "local", { max_workers: 1 });
  for (const i of [1, 2]) sim.ticket(`work ${i}`);
  const gpu = createTicket(sim.db, "human:me", { title: "train it", labels: ["needs:gpu"] });
  assert.equal((await sim.run("2m", "10s")).length, 1, "a cap of one on this machine");
  patchMachine(sim.db, "human:me", "local", { max_workers: null, enabled: false });
  assert.deepEqual(await sim.run("2m", "10s"), [], "switched off: nothing new starts");
  patchMachine(sim.db, "human:me", "local", { enabled: true });
  const started = await sim.run("2m", "10s");
  assert.equal(started.length, 1, "the other plain ticket");
  assert.ok(!started.includes(gpu.id) && sim.get(gpu.id).status === "todo", "the gpu ticket waits for a machine with a gpu");
  patchMachine(sim.db, "human:me", "local", { labels: ["gpu"] });
  assert.deepEqual(await sim.run("1m", "10s"), [gpu.id]);
});

test("each machine has its own workers: a worker machine's slot takes the work it can run, whatever this one has on", async () => {
  // This machine runs one worker at a time; box has one more, and only a llama.cpp server (pi/llamacpp/local).
  sim = new Sim({ start: "2026-12-02T23:00:00Z", maxWorkers: 1 });
  const offers = { harnesses: ["pi"], connections: { "pi/llamacpp": { ready: true, why: null, custom: true, models: ["local"] } } };
  sim.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, max_workers, labels, notes, created_at, updated_at, token_hash, last_seen, offers) VALUES ('box', 'node', 1, 1, '[]', '', ?, ?, 'h', ?, ?)",
    )
    .run(sim.now(), sim.now(), sim.now(), JSON.stringify(offers));
  const a = sim.ticket("Order history: gate the clear button");
  const b = sim.ticket("Order history: wrap long emails");
  const local1 = createTicket(sim.db, "human:me", { title: "Docs: tidy the glossary", repo: "clone", model: "pi/llamacpp/local" });
  const local2 = createTicket(sim.db, "human:me", { title: "Docs: fix broken links", repo: "clone", model: "pi/llamacpp/local" });

  const started = await sim.tick();
  assert.ok(started.includes(a.id), "this machine's one worker");
  assert.ok(started.includes(local1.id), "box's worker, though this machine is full: it isn't out of maxWorkers");
  assert.equal((sim.db.prepare("SELECT machine FROM workers WHERE ticket = ?").get(local1.id) as { machine: string }).machine, "box");
  assert.equal(started.length, 2);
  assert.equal(sim.get(b.id).status, "todo", "box can't run Claude Code, so its slot isn't this ticket's");
  assert.equal(sim.get(local2.id).status, "todo", "box is running its one");
});

test("a model only a worker machine's server has joins the Models page, role lists and the lead's brief, with where it is", () => {
  sim = new Sim({ start: "2026-12-02T22:00:00Z" });
  const offers = {
    harnesses: ["pi"],
    connections: {
      "pi/llamacpp": { ready: true, why: null, custom: true, models: ["local"] },
      "pi/ollama": { ready: false, why: "the server didn't answer", custom: true, models: ["qwen3-coder:30b"] },
      "pi/openrouter": { ready: true, why: null, custom: false },
    },
  };
  const join = (name: string, seen: number) =>
    sim.db
      .prepare(
        "INSERT INTO machines (name, kind, enabled, labels, notes, created_at, updated_at, token_hash, last_seen, offers) VALUES (?, 'node', 1, '[]', '', ?, ?, 'h', ?, ?)",
      )
      .run(name, sim.now(), sim.now(), seen, JSON.stringify(offers));
  join("box", sim.now());
  join("attic", sim.now() - 3_600_000);
  const box = getMachine(sim.db, "box");
  assert.ok(box);
  assert.deepEqual(nodeModels(box), ["pi/llamacpp/local"], "a ready server's models; a server that's down, or a hosted catalog, isn't one");

  // The hub's own discovery has pi with OpenRouter only; the node's server joins it, with where it is.
  const hub = {
    at: 0,
    offers: [],
    harnesses: [
      {
        name: "pi",
        installed: true,
        ready: true,
        detail: "",
        connections: [
          {
            key: "pi/openrouter",
            harness: "pi",
            id: "openrouter",
            name: "OpenRouter",
            auth: "api-key" as const,
            ready: true,
            why: null,
            custom: false,
            models: 300,
          },
        ],
      },
    ],
  };
  const { d, on } = withNodeServers(hub, sim.db);
  const conn = d.harnesses[0]?.connections.find((cn) => cn.key === "pi/llamacpp");
  assert.ok(conn, "the Models page gets a pi/llamacpp connection to switch");
  assert.equal(conn.name, "llamacpp on box, attic (offline)", "named for where it is, reachable machines first");
  assert.deepEqual(on.get("pi/llamacpp"), ["box", "attic (offline)"]);
  assert.deepEqual(
    d.offers.map((o) => [o.route, o.custom, o.cost]),
    [["pi/llamacpp/local", true, { input: 0, output: 0 }]],
  );
  assert.ok(!d.harnesses[0]?.connections.some((cn) => cn.key === "pi/ollama"), "a server that's down there isn't offered");

  // A connection this machine has itself stays its own: the hub's server, not the node's report of one.
  const both = withNodeServers(
    {
      ...hub,
      harnesses: [
        {
          ...hub.harnesses[0]!,
          connections: [
            ...hub.harnesses[0]!.connections,
            {
              key: "pi/llamacpp",
              harness: "pi",
              id: "llamacpp",
              name: "llamacpp",
              auth: "server" as const,
              ready: true,
              why: null,
              custom: true,
              models: 1,
            },
          ],
        },
      ],
    },
    sim.db,
  );
  assert.equal(both.d.harnesses[0]?.connections.filter((cn) => cn.key === "pi/llamacpp").length, 1);
  assert.equal(both.on.size, 0);
});

test("a pull request's round goes to a worker machine like any work: radar pr runs there through the hub", async () => {
  sim = new Sim({ start: "2026-12-17T07:50:00Z", maxWorkers: 1 });
  const offers = { harnesses: ["pi"], connections: { "pi/llamacpp": { ready: true, why: null, custom: true, models: ["local"] } } };
  sim.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, max_workers, labels, notes, created_at, updated_at, token_hash, last_seen, offers) VALUES ('box', 'node', 1, 2, '[]', '', ?, ?, 'h', ?, ?)",
    )
    .run(sim.now(), sim.now(), sim.now(), JSON.stringify(offers));
  const busy = sim.ticket("Order history: gate the clear button");
  sim.pr(150, { checks: [{ name: "lint", state: "fail", url: null }] });
  sim.sync();
  const round = sim.prTicket(150) as string;
  patchTicket(sim.db, "human:me", round, { model: "pi/llamacpp/local" });
  const base = sim.get(round).base as string;
  execFileSync("git", ["-C", sim.w.clone, "branch", base]); // the PR's branch, as the hub's clone has it

  const started = await sim.tick();
  assert.ok(started.includes(busy.id) && started.includes(round), "this machine's one worker, and box's");
  assert.ok(sim.db.prepare("SELECT 1 FROM workers WHERE ticket = ? AND machine = 'box'").get(round), "the round runs on box");
});

test("work a worker machine hasn't picked up goes back to the queue, at no cost, once the machine stops taking work", async () => {
  sim = new Sim({ start: "2026-12-18T20:00:00Z", maxWorkers: 1 });
  const offers = { harnesses: ["pi"], connections: { "pi/llamacpp": { ready: true, why: null, custom: true, models: ["local"] } } };
  sim.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, max_workers, labels, notes, created_at, updated_at, token_hash, last_seen, offers, version) VALUES ('box', 'node', 1, 1, '[]', '', ?, ?, 'h', ?, ?, ?)",
    )
    .run(sim.now(), sim.now(), sim.now(), JSON.stringify(offers), RADAR_VERSION);
  const busy = sim.ticket("Order history: gate the clear button");
  const t = createTicket(sim.db, "human:me", { title: "Docs: tidy the glossary", repo: "clone", model: "pi/llamacpp/local" });
  const started = await sim.tick();
  assert.ok(started.includes(t.id) && started.includes(busy.id));
  assert.ok(sim.db.prepare("SELECT 1 FROM assignments WHERE ticket = ? AND picked_at IS NULL").get(t.id), "waiting for box");

  // Box is switched off before its next poll: its assignment goes back at once, not when the claim's lease runs out.
  patchMachine(sim.db, "human:me", "box", { enabled: false });
  sim.advance("10s");
  await sim.tick();
  assert.ok(sim.queued(t.id), "its run wants the next worker");
  assert.equal(sim.get(t.id).attempts, 0, "the machine kept it from starting, not the ticket");
  assert.equal(sim.count("assignment_withdrawn"), 1);
  assert.equal(sim.db.prepare("SELECT COUNT(*) AS n FROM assignments WHERE ticket = ?").get(t.id)?.n, 0);
});

test("a hub that starts on a new version refuses a machine whose last poll was another, before its next poll", async () => {
  sim = new Sim({ start: "2026-12-18T20:40:00Z" });
  sim.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, max_workers, labels, notes, created_at, updated_at, token_hash, last_seen, offers, version) VALUES ('box', 'node', 1, 1, '[]', '', ?, ?, 'h', ?, '{}', '0.0.1')",
    )
    .run(sim.now(), sim.now(), sim.now());
  assert.equal(noWork(getMachine(sim.db, "box") as never), null, "the old hub took its work");
  const hub = await startHub({ db: sim.db, home: sim.w.home, log: consoleLogger("t", "off") }, { port: 0, host: "127.0.0.1" });
  try {
    assert.match(noWork(getMachine(sim.db, "box") as never) ?? "", /runs Radar 0\.0\.1/);
    assert.equal(sim.count("machine_refused"), 1);
  } finally {
    hub.close();
  }
});

test("the briefing names every machine's worker cap: maxWorkers holds this machine, a worker machine's own is on top", () => {
  sim = new Sim({ start: "2026-12-18T20:00:00Z", maxWorkers: 5 });
  assert.equal(capsLine(listMachines(sim.db), 5), "up to 5 workers at once");
  sim.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, max_workers, labels, notes, created_at, updated_at, token_hash, last_seen, offers, version) VALUES ('box', 'node', 1, 1, '[]', '', ?, ?, 'h', ?, '{}', ?)",
    )
    .run(sim.now(), sim.now(), sim.now(), RADAR_VERSION);
  assert.equal(capsLine(listMachines(sim.db), 5), "up to 6 workers at once (5 on this machine, 1 on box)");
  patchMachine(sim.db, "human:me", "local", { max_workers: 3 });
  assert.equal(capsLine(listMachines(sim.db), 5), "up to 4 workers at once (3 on this machine, 1 on box)");
  patchMachine(sim.db, "human:me", "box", { enabled: false });
  assert.equal(capsLine(listMachines(sim.db), 5), "up to 3 workers at once; box is switched off");
  assert.deepEqual(
    workerCaps(listMachines(sim.db), 5).map((x) => [x.name, x.cap]),
    [
      ["local", 3],
      ["box", 0],
    ],
  );
});
