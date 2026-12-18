// A worker machine, end to end, on one computer: a hub and a node as two Radar homes. Everything real but the agent
// (a shell script stands in for it): the hub's HTTPS server and its certificate, the join, the node's daemon and its
// loopback door, git over HTTP both ways, the agent's `radar done` run on the hub as that run, and the hand-back.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { type ConductorCtx, tick } from "../src/conductor/conductor.ts";
import { openDb } from "../src/data/db.ts";
import { patchConfig } from "../src/lib/config.ts";
import { ensureHome, homeAt } from "../src/lib/home.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { RADAR_CMD } from "../src/lib/self.ts";
import { listMachines, patchMachine } from "../src/machines/machines.ts";
import { addMachine, decodeJoin, encodeJoin, hubCert, machineOf } from "../src/machines/trust.ts";
import { startHub } from "../src/node/hub.ts";
import { join_, runNode } from "../src/node/node.ts";
import { addRepo } from "../src/pool/pool.ts";
import { createTicket, getTicket } from "../src/tasks/tickets.ts";
import { g, NO_BUDGET, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

/** Where to look when a wait times out: every log the homes wrote. */
let logDirs: string[] = [];
const until = async (what: string, ok: () => boolean, ms = 60_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) {
      for (const dir of logDirs) {
        if (!existsSync(dir)) continue;
        for (const f of readdirSync(dir))
          if (/\.(log|jsonl)$/.test(f)) console.log(`==== ${dir}/${f}\n${readFileSync(join(dir, f), "utf8").slice(-3000)}`);
      }
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
};

test("a join code pins the hub: a server with another certificate is refused, and a code works once", async () => {
  const hub = await startHub({ db: w.db, home: w.home, log: consoleLogger("t", "off") }, { port: 0, host: "127.0.0.1" });
  try {
    const nodeHome = ensureHome(homeAt(join(w.dir, "node")));
    const { code } = addMachine(
      { db: w.db, home: w.home, cfg: { hubUrl: `https://127.0.0.1:${hub.port}`, hubPort: hub.port } },
      "human:me",
      "box",
    );
    const wrong = encodeJoin({ ...decodeJoin(code), f: hubCert(w.home).fingerprint.replace(/^../, "00") });
    await assert.rejects(join_(nodeHome, wrong), /isn't the hub the code was made by/);
    const conf = await join_(nodeHome, code);
    assert.equal(machineOf(w.db, conf.token), "box");
    await assert.rejects(join_(nodeHome, code), /used, expired or unknown/, "once only");
  } finally {
    hub.close();
  }
});

test("which machines work for the hub is the person's: no agent adds, removes or connects one", async () => {
  const { decide } = await import("../src/policy/policy.ts");
  const { loadRole } = await import("../src/roles/roles.ts");
  const lead = loadRole(w.home, "lead");
  for (const cmd of ["radar machine add box", "radar machine remove box", "radar hub", "radar node join radar1.x", "radar node run"])
    assert.equal(decide({ tool: "bash", name: "Bash", input: { command: cmd }, cwd: "/tmp" }, lead, w.home).allow, false, cmd);
  assert.equal(decide({ tool: "bash", name: "Bash", input: { command: "radar machine list" }, cwd: "/tmp" }, lead, w.home).allow, true);
});

test("a ticket handed to a worker machine runs there and comes back: branch, output, hand-back", { timeout: 180_000 }, async () => {
  // The hub: a repo whose work lands locally (no PR), the review gate off (no model here), this machine switched off.
  addRepo(w.pc, { path: w.clone, pool_size: 1, land: "local" });
  patchConfig(w.home, { gate: "off", budget: NO_BUDGET });
  const t = createTicket(w.db, "human:me", { title: "Add a feature file", repo: "clone" });
  const log = consoleLogger("t", "off");
  const hub = await startHub({ db: w.db, home: w.home, log }, { port: 0, host: "127.0.0.1" });
  // The node: its own home.
  const nodeHome = ensureHome(homeAt(join(w.dir, "node")));
  patchConfig(nodeHome, { budget: NO_BUDGET });
  logDirs = [join(nodeHome.logs, "workers"), nodeHome.logs, w.home.logs];
  const ac = new AbortController();
  const saved = { ...process.env };
  // The agent: commit a file, then hand back as any worker would. Its `radar done` runs on the hub, as this run.
  // The command stands in for the agent, but the hub places work only on a machine whose harness is installed and
  // logged in: a stand-in `claude` says it is, so this runs where none is (CI). The local one, if any, is shadowed.
  const bin = join(w.dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh\ncase "$1" in\n  auth) echo '{"loggedIn":true,"authMethod":"claude.ai"}' ;;\n  *) echo "2.0.0 (Claude Code)" ;;\nesac\n`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.RADAR_WORKER_COMMAND = JSON.stringify([
    "sh",
    "-c",
    `git fetch -q && git rev-parse origin/main > base.txt && echo hello > feature.txt && git add feature.txt base.txt && git -c user.name=t -c user.email=t@t commit -qm "feat: add feature" && ${RADAR_CMD} done "$RADAR_TICKET" --handoff "added feature.txt" && echo done-ok`,
  ]);
  let daemon: Promise<void> | null = null;
  try {
    const { code } = addMachine(
      { db: w.db, home: w.home, cfg: { hubUrl: `https://127.0.0.1:${hub.port}`, hubPort: hub.port } },
      "human:me",
      "box",
    );
    await join_(nodeHome, code);
    process.env.RADAR_HOME = nodeHome.root;
    daemon = runNode({ home: nodeHome, log }, { signal: ac.signal, viewer: null }); // no viewer pane: never the person's Herdr
    await until("the node to connect", () => listMachines(w.db).some((m) => m.name === "box" && m.online));
    patchMachine(w.db, "human:me", "local", { enabled: false });

    const c: ConductorCtx = {
      db: w.db,
      home: w.home,
      cfg: { ...w.cfg, gate: "off" },
      log,
      launcher: {
        start: async () => {
          throw new Error("nothing starts here: this machine is off");
        },
        close: async () => {},
      },
      workCommand: (id, e) => `radar work ${id} --epoch ${e}`,
    };
    const r = await tick(c);
    // The forge's main moves on after the hub last read it: a node's fetch still gets it, through the hub.
    writeFileSync(join(w.upstream, "later.txt"), "later\n");
    g(w.upstream, "add", "later.txt");
    g(w.upstream, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "later");
    const forgeMain = g(w.upstream, "rev-parse", "HEAD");
    assert.notEqual(g(w.clone, "rev-parse", "refs/remotes/origin/main"), forgeMain);
    assert.deepEqual(r.started, [t.id], "handed to the node");
    assert.equal((w.db.prepare("SELECT machine FROM workers WHERE ticket = ?").get(t.id) as { machine: string }).machine, "box");

    await until("the hand-back", () => getTicket(w.db, t.id)?.status === "review", 90_000);
    const after = getTicket(w.db, t.id);
    assert.match(after?.handoff ?? "", /added feature\.txt/);
    // The branch came home: the hub's clone has the commit, though the work ran elsewhere.
    assert.equal(g(w.clone, "log", "-1", "--format=%s", `refs/heads/${after?.branch}`), "feat: add feature");
    assert.equal(g(w.clone, "show", `refs/heads/${after?.branch}:feature.txt`), "hello");
    // Its origin/main was the forge's main, as the hub fetched it for the node: not the hub's local branch.
    assert.equal(g(w.clone, "show", `refs/heads/${after?.branch}:base.txt`), forgeMain);
    // The run ended on the hub: its exit is recorded against its configuration, and its token is gone. (A stand-in
    // command runs interactively, so it streams nothing for radar peek; a headless agent's steps are shipped.)
    await until(
      "the run's end",
      () => Boolean(w.db.prepare("SELECT 1 FROM events WHERE kind = 'agent_exit' AND ticket = ?").get(t.id)),
      30_000,
    );
    const exit = JSON.parse(
      (w.db.prepare("SELECT payload FROM events WHERE kind = 'agent_exit' AND ticket = ?").get(t.id) as { payload: string }).payload,
    ) as { code: number; route?: string };
    assert.equal(exit.code, 0);
    assert.ok(exit.route, "recorded against the configuration the hub chose");
    await until("the run's token to be forgotten", () => !w.db.prepare("SELECT 1 FROM run_tokens WHERE ticket = ?").get(t.id), 30_000);
    // The node's own home kept its checkout for next time, and holds no claim.
    const nodeDb = openDb(nodeHome.db);
    assert.equal((nodeDb.prepare("SELECT state FROM slots").get() as { state: string }).state, "free");
    nodeDb.close();
  } finally {
    ac.abort();
    await daemon?.catch(() => {});
    hub.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
