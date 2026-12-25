import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { commands } from "../src/cli/commands/index.ts";
import { helpText } from "../src/cli/help.ts";
import { operatingSection } from "../src/context/compile.ts";
import { clearHeartbeat, conductorState, isConductor, setupProblems, situation, writeHeartbeat } from "../src/context/situation.ts";
import { nowMs } from "../src/lib/time.ts";
import { addRepo } from "../src/pool/pool.ts";
import { loadRole } from "../src/roles/roles.ts";
import { createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

test("the operating manual names only commands that exist, and fills in the ticket moves from code", () => {
  const text = operatingSection(w.home);
  assert.doesNotMatch(text, /\{\{/, "every placeholder filled");
  assert.match(text, /backlog → todo \| cancelled/);
  assert.match(text, /in_progress → review/);
  const help = helpText(commands());
  // What radar help lists, and radar help itself.
  const known = new Set([...[...help.matchAll(/^\s+radar ([a-z]+)/gm)].map((m) => m[1]), "help"]);
  for (const [, cmd] of text.matchAll(/`radar ([a-z]+)/g))
    assert.ok(known.has(cmd), `the manual mentions radar ${cmd}, which isn't a command`);
  // The lead's skills hold the how-to the manual points at: what they name must exist too.
  for (const s of loadRole(w.home, "lead").skills) {
    const body = readFileSync(join(import.meta.dirname, "../defaults/skills", s, "SKILL.md"), "utf8");
    for (const [, cmd] of body.matchAll(/`radar ([a-z]+)/g))
      assert.ok(known.has(cmd), `the ${s} skill mentions radar ${cmd}, which isn't a command`);
    // Each area of the controls names the skill for it (research is for the research itself, not an area).
    if (s !== "research") assert.ok(text.includes(`(\`${s}\`)`), `the manual's controls point at the ${s} skill`);
  }
});

test("the conductor counts as running only while its heartbeat is fresh and its process alive", () => {
  const cfg = { ...w.cfg, tickMs: 5_000 };
  assert.equal(conductorState(w.home, cfg).running, false);
  writeHeartbeat(w.home, nowMs());
  assert.equal(conductorState(w.home, cfg).running, true);
  assert.match(situation({ ...w, cfg }), /The conductor is running[\s\S]*Filing into todo is starting work/);
  writeFileSync(join(w.home.root, "conductor.json"), JSON.stringify({ pid: process.pid, startedAt: 0, at: nowMs() - 3_600_000 }));
  clearHeartbeat(w.home);
  assert.equal(conductorState(w.home, cfg).running, false, "cleared on the way out");
});

test("a conductor in a long pass still counts as running: its beat is old, its process is there", async () => {
  const cfg = { ...w.cfg, tickMs: 5_000 };
  const old = { startedAt: nowMs() - 7_200_000, at: nowMs() - 600_000 };
  const beat = (pid: number) => writeFileSync(join(w.home.root, "conductor.json"), JSON.stringify({ pid, ...old }));
  // Another process that has the pid since isn't the conductor.
  beat(process.pid);
  assert.equal(conductorState(w.home, cfg).running, false);

  const titled = "process.title = 'radar-conductor'; process.stdout.write('up'); setInterval(() => {}, 1000)";
  const child = spawn(process.execPath, ["-e", titled], { cwd: w.home.root, stdio: ["ignore", "pipe", "ignore"] });
  try {
    await once(child.stdout, "data");
    beat(child.pid as number);
    assert.deepEqual(conductorState(w.home, cfg), { running: true, pid: child.pid, since: old.startedAt, lastTick: old.at });
  } finally {
    child.kill();
    await once(child, "exit");
  }
  assert.equal(conductorState(w.home, cfg).running, false, "gone with its process");
});

test("a conductor is known by its title or its command line", () => {
  for (const yes of ["radar-conductor", "radar-conductor  ", "node /opt/radar/bin/radar.js conductor", "radar conductor"])
    assert.ok(isConductor(yes), yes);
  for (const no of ["radar-ui", "node radar.js conductor --once", "vim radar-conductor.md", "tail -f radar-conductor.log"])
    assert.ok(!isConductor(no), no);
});

test("the briefing says what's queued, what's waiting on the person and what's misconfigured", () => {
  writeFileSync(join(w.clone, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  createTicket(w.db, "human:t", { title: "Fix the thing", repo: repo.name, status: "todo", priority: 1 });
  createTicket(w.db, "human:t", { title: "Someday", status: "backlog" });
  const s = situation({ ...w, cfg: w.cfg }, { since: nowMs() - 60_000 });
  assert.match(s, /Queued: 1 in todo; 1 ready now/);
  assert.match(s, /Next to start: rd-\w+ P1 "Fix the thing"/);
  assert.match(s, /1 in backlog \(parked; never start on their own\)/);
  assert.match(s, new RegExp(`Repo ${repo.name} .*install: none set`));
  assert.match(s, /Since you last talked/);
  assert.ok(
    setupProblems(w.db, w.home, w.cfg).some((p) => new RegExp(`repo ${repo.name} has .*pnpm-lock.yaml.* but no install command`).test(p)),
  );
});

test("radar stop closes Radar's tabs and workers (conductor first, its own tab last), ends their runs, and leaves the rest", async () => {
  const { mkdtempSync, writeFileSync: write } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { stopSession } = await import("../src/herdr/session.ts");
  const sock = join(mkdtempSync(join(tmpdir(), "radar-sock-")), "herdr.sock");
  write(sock, "");
  const before = process.env.HERDR_SOCKET_PATH;
  process.env.HERDR_SOCKET_PATH = sock;
  const t = createTicket(w.db, "human:t", { title: "busy", status: "todo" });
  w.db
    .prepare("UPDATE tickets SET status = 'in_progress', claim_epoch = 1, claimed_by = 'w', lease_expires_at = ? WHERE id = ?")
    .run(nowMs() + 60_000, t.id);
  w.db
    .prepare("INSERT INTO workers (ticket, epoch, tab_id, pane_id, cwd, started_at) VALUES (?, 1, 't9', 'p9', '/x', ?)")
    .run(t.id, nowMs());
  const { recordPane } = await import("../src/herdr/panes.ts");
  const herdrPanes = await import("../src/data/tables/herdr-panes.ts");
  const pane = (pane_id: string, tab_id: string) =>
    recordPane(w.db, {
      pane: { pane_id, tab_id, workspace_id: "w" },
      workspaceId: "w",
      tabId: tab_id,
      label: "busy",
      owner: { kind: "worker", ticket: t.id, epoch: 1 },
      now: nowMs(),
    });
  const inWorkerTab = pane("p9", "t9");
  const inFailedTab = pane("p11", "t11"); // a workers tab whose close Herdr refuses
  const tabs = [
    ["t1", "1"],
    ["t2", "radar"],
    ["t3", "inbox"],
    ["t4", "conductor"],
    ["t5", "ui"],
    ["t6", "logs"],
    ["t9", t.id],
    ["t10", "notes"],
    ["t11", "workers 2"],
  ].map(([tab_id, label]) => ({ tab_id, label }));
  const closed: string[] = [];
  const fake = {
    workspaces: async () => [{ workspace_id: "w", label: w.cfg.workspace }],
    tabs: async () => tabs,
    closeTab: async (id: string) => {
      if (id === "t11") throw new Error("tab.close: no reply in 30000 ms");
      closed.push(id);
    },
  };
  try {
    await stopSession({ ...w, cfg: w.cfg, log: w.pc.log, server: false, say: () => {}, currentTab: () => "t2" }, fake as never);
  } finally {
    if (before === undefined) delete process.env.HERDR_SOCKET_PATH;
    else process.env.HERDR_SOCKET_PATH = before;
  }
  assert.deepEqual(closed, ["t4", "t9", "t3", "t5", "t6", "t2"], "conductor, worker, the rest, then its own tab last");
  assert.ok(!closed.includes("t1") && !closed.includes("t10"), "tabs Radar didn't open stay");
  assert.equal((w.db.prepare("SELECT status FROM tickets WHERE id = ?").get(t.id) as { status: string }).status, "todo");
  const run = w.db.prepare("SELECT ended_at, outcome, tab_closed FROM workers WHERE ticket = ?").get(t.id) as {
    ended_at: number | null;
    outcome: string;
    tab_closed: number;
  };
  assert.ok(run.ended_at, "its run ended with its claim");
  assert.equal(run.outcome, "stopped");
  assert.equal(run.tab_closed, 1, "its tab closed");
  assert.equal(herdrPanes.get(w.db, inWorkerTab)?.closed_how, "stop", "the pane in a tab Herdr closed is marked closed");
  assert.equal(herdrPanes.get(w.db, inFailedTab)?.closed_at, null, "one in a tab that didn't close stays open, for the sweep");
});

test("registry credentials: a repo's private registry without credentials is flagged before anything runs", async () => {
  const { credentialProblems, installEnv, isAuthFailure, registriesOf } = await import("../src/pool/registries.ts");
  writeFileSync(
    join(w.clone, ".npmrc"),
    "@acme:registry=https://npm.pkg.github.com\nregistry=https://registry.npmjs.org/\nalways-auth=true\n",
  );
  writeFileSync(join(w.home.root, "npmrc"), "# Radar's own npmrc: no credentials yet\n");
  assert.deepEqual(registriesOf(w.clone), ["npm.pkg.github.com/"], "the public registry needs nothing");
  const repo = { name: "app", path: w.clone };
  assert.match(
    credentialProblems(w.home, { registries: [] }, repo)[0] ?? "",
    /no credentials for it[\s\S]*radar registry add npm.pkg.github.com --token-command "gh auth token"/,
  );
  process.env.RADAR_TEST_TOKEN = "t0ken";
  try {
    const cfg = { registries: [{ host: "npm.pkg.github.com", tokenEnv: "RADAR_TEST_TOKEN" }] };
    assert.deepEqual(credentialProblems(w.home, cfg, repo), []);
    const env = installEnv(w.home, cfg);
    assert.equal(env["npm_config_//npm.pkg.github.com/:_authToken"], "t0ken");
    assert.equal(env.NPM_CONFIG_USERCONFIG, join(w.home.root, "npmrc"), "Radar's own npmrc, once there is one");
  } finally {
    delete process.env.RADAR_TEST_TOKEN;
  }
  assert.match(
    credentialProblems(w.home, { registries: [{ host: "npm.pkg.github.com", tokenEnv: "RADAR_TEST_TOKEN" }] }, repo)[0] ?? "",
    /can't get its token: \$RADAR_TEST_TOKEN isn't set/,
  );
  assert.ok(isAuthFailure("ERR_PNPM_FETCH_401 GET https://npm.pkg.github.com/@acme%2Fx: Unauthorized - 401"));
  assert.ok(!isAuthFailure("ERR_PNPM_OUTDATED_LOCKFILE"));
});

test("the lead hears what needs judgement: hand-backs, failures and agents' questions, not what the person did", async () => {
  const { event } = await import("../src/data/db.ts");
  const { leadCursor, leadEvents } = await import("../src/lead/wake.ts");
  const start = leadCursor(w.db);
  const a = createTicket(w.db, "human:t", { title: "Fix the login bug" });
  const b = createTicket(w.db, "human:t", { title: "Upgrade pnpm" });
  w.db.prepare("UPDATE tickets SET handoff = 'Fixed; tests pass' WHERE id = ?").run(a.id);
  w.db.prepare("UPDATE tickets SET last_error = 'install failed: 401' WHERE id = ?").run(b.id);
  event(w.db, `agent:worker-${a.id}`, "released", a.id, { epoch: 1, to: "review", attempts: 0, parked: false, retry_at: null });
  event(w.db, "conductor", "released", b.id, { epoch: 1, to: "todo", attempts: 3, parked: true, retry_at: null });
  const { createAsk } = await import("../src/inbox/asks.ts");
  createAsk(w.db, `agent:worker-${b.id}`, { id: "ask-1", ticket: b.id, question: "Which token?" });
  event(w.db, "human:stop", "released", a.id, { epoch: 2, to: "todo", attempts: 0, parked: false, retry_at: null });
  const { items } = leadEvents(w.db, start);
  const [handedBack, parked, asked, ...rest] = items.map((i) => i.text);
  assert.equal(handedBack, `${a.id} “Fix the login bug” is back for review: Fixed; tests pass`);
  assert.equal(parked, `${b.id} “Upgrade pnpm” parked after 3 failed attempts: install failed: 401`);
  // A worker's question is the lead's first: answer it, or pass it on, before it goes to the person by itself.
  assert.match(asked ?? "", /asks you \(ask-1\): “Which token\?”.*radar answer ask-1.*radar ask escalate ask-1.*goes to them by itself at/);
  assert.deepEqual(rest, [], "not what the person did");
});

test("the waker wakes an idle lead with one short line: once its turn has had time to end, idle, the box empty and still, not too soon", async () => {
  const { event } = await import("../src/data/db.ts");
  const { LeadWaker, leadCursor, leadEvents, beatListener } = await import("../src/lead/wake.ts");
  const { consoleLogger } = await import("../src/lib/log.ts");
  const { FakeLeadTab } = await import("./fakes.ts");
  leadCursor(w.db);
  const t = createTicket(w.db, "human:t", { title: "Ship it" });
  event(w.db, `agent:worker-${t.id}`, "released", t.id, { epoch: 1, to: "done", attempts: 0, parked: false, retry_at: null });
  const tab = new FakeLeadTab();
  tab.status = "working";
  const waker = new LeadWaker({ db: w.db, cfg: { leadWake: "watch", leadWakeEveryMs: 180_000 }, log: consoleLogger("t", "off") }, tab, {
    pause: async () => {},
  });
  let now = nowMs() + 5_000;
  tab.status = "idle";
  assert.equal(await waker.tick(now), null, "news this fresh waits: the lead's turn end or the person's message may deliver it");
  now += LeadWaker.WAIT_MS;
  beatListener(w.db, now);
  assert.equal(await waker.tick(now), null, "the lead's own listener (pi's extension) delivers it");
  beatListener(w.db, 0);
  tab.status = "working";
  assert.equal(await waker.tick(now), null, "the lead is working: its turn's end delivers it");
  tab.status = "idle";
  tab.personTypes("half a thought");
  assert.equal(await waker.tick((now += 5_000)), null, "someone's typing");
  assert.equal(await waker.tick((now += 5_000)), null, "a draft in the input box");
  tab.personTypes("");
  assert.equal(await waker.tick((now += 5_000)), null, "the box has to stay empty and still for two looks");
  const text = await waker.tick((now += 5_000));
  assert.equal(text, "[conductor] 1 update waiting: radar events");
  assert.doesNotMatch(text ?? "", /events --wait/, "no listening duty for the lead");
  assert.deepEqual(tab.sent, [text]);
  assert.equal(leadEvents(w.db, leadCursor(w.db)).items.length, 1, "the news itself waits for radar events or the turn's end");
  assert.equal(await waker.tick((now += 61_000)), null, "woken once about it");
  event(w.db, `agent:worker-${t.id}`, "released", t.id, { epoch: 2, to: "done", attempts: 0, parked: false, retry_at: null });
  await waker.tick((now += 61_000));
  assert.equal(await waker.tick((now += 5_000)), null, "at most one wake every few minutes");
  assert.equal(tab.sent.length, 1);
});

test("the lead's prompt hook hands it what's waiting, once, and asks it to do nothing to hear more", async () => {
  const { event } = await import("../src/data/db.ts");
  const { leadBriefing, leadCursor, leadEvents } = await import("../src/lead/wake.ts");
  leadCursor(w.db);
  assert.equal(leadBriefing(w.db), "", "nothing waiting, nothing said");
  const t = createTicket(w.db, "human:t", { title: "Brief it" });
  event(w.db, `agent:worker-${t.id}`, "released", t.id, { epoch: 1, to: "done", attempts: 0, parked: false, retry_at: null });
  const said = leadBriefing(w.db);
  assert.match(said, /^\[news\] Since you last looked/);
  assert.match(said, /“Brief it” finished/);
  assert.doesNotMatch(said, /events --wait|listening/);
  assert.equal(leadEvents(w.db, leadCursor(w.db)).items.length, 0, "handed over once");
});

test("as the lead's turn ends, what came in meanwhile is handed to it in its harness's own way; workers get nothing", async () => {
  const { event } = await import("../src/data/db.ts");
  const { leadCursor, listenerAlive } = await import("../src/lead/wake.ts");
  const { handleHook } = await import("../src/hook/hook.ts");
  const { consoleLogger } = await import("../src/lib/log.ts");
  const ctx = (env: NodeJS.ProcessEnv) => ({ home: w.home, db: w.db, log: consoleLogger("t", "off"), env });
  const lead = ctx({ RADAR_ROLE: "lead" });
  leadCursor(w.db);
  const finish = (title: string) => {
    const t = createTicket(w.db, "human:t", { title });
    event(w.db, `agent:worker-${t.id}`, "released", t.id, { epoch: 1, to: "done", attempts: 0, parked: false, retry_at: null });
  };
  // Nothing new: the turn ends as it would have.
  assert.equal(handleHook(lead, "stop", "claude", "{}"), "");
  assert.equal(handleHook(lead, "stop", "codex", "{}"), "");
  assert.deepEqual(JSON.parse(handleHook(lead, "stop", "pi", "{}")), {});
  // Claude Code and Codex: the Stop hook blocks the stop, with the news as what to do next.
  finish("One");
  const claude = JSON.parse(handleHook(lead, "stop", "claude", JSON.stringify({ stop_hook_active: false })));
  assert.equal(claude.decision, "block");
  assert.match(claude.reason, /^\[news\] Came in while you worked[\s\S]*“One” finished/);
  assert.equal(
    handleHook(lead, "stop", "claude", JSON.stringify({ stop_hook_active: true })),
    "",
    "handed over once: the next stop goes through",
  );
  finish("Two");
  const codex = JSON.parse(handleHook(lead, "stop", "codex", "{}"));
  assert.equal(codex.decision, "block");
  assert.match(codex.reason, /“Two” finished/);
  // pi: its extension sends the text in itself; asking while idle says something listens, so the conductor won't type.
  finish("Three");
  assert.equal(listenerAlive(w.db), false);
  assert.match(JSON.parse(handleHook(lead, "stop", "pi", JSON.stringify({ idle: true }))).text, /“Three” finished/);
  assert.equal(listenerAlive(w.db), true);
  // A worker (or any other role) ending its turn gets nothing, and the lead's news stays the lead's.
  finish("Four");
  assert.equal(handleHook(ctx({ RADAR_ROLE: "coder", RADAR_TICKET: "rd-aaaaaa", RADAR_EPOCH: "1" }), "stop", "claude", "{}"), "");
  assert.equal(handleHook(ctx({ RADAR_ROLE: "reviewer" }), "stop", "codex", "{}"), "");
  assert.match(JSON.parse(handleHook(lead, "stop", "claude", "{}")).reason, /“Four” finished/);
});

test("the lead starts with a debrief of every control it has over the queue and its workers, whole, within its budget", async () => {
  const { compile } = await import("../src/context/compile.ts");
  const r = compile({ db: w.db, home: w.home, cfg: w.cfg }, { role: "lead", task: "" });
  const text = `${r.system}\n${r.prompt}`;
  assert.match(text, /Your controls, at a glance/);
  for (const cmd of [
    "radar peek",
    "radar tell",
    "radar models brief",
    "radar models route",
    "radar pr shepherd",
    "radar pr round",
    "radar land",
    "radar proposal",
    "radar resume",
    "radar ask",
    "radar status",
    "--model",
    "--land local",
  ])
    assert.ok(text.includes(cmd), `the lead's debrief names ${cmd}`);
  // With room to spare: over budget, the compiler trims the lead's memory first, and a real home's state is longer than
  // this empty one's.
  const budget = (await import("../src/roles/roles.ts")).loadRole(w.home, "lead").budget;
  assert.ok(r.tokens <= budget - 2000, `within the lead's budget, with room for its memory and state (${r.tokens} of ${budget})`);
});

test("the briefing lists what waits on the lead's decision every time, not only as news: proposals, and workers' asks", async () => {
  const { createAsk } = await import("../src/inbox/asks.ts");
  const p = createTicket(w.db, "human:t", { title: "Split the vendor import" });
  w.db.prepare("UPDATE tickets SET status = 'review', outcome = 'propose', updated_at = ? WHERE id = ?").run(nowMs() - 3 * 3_600_000, p.id);
  createAsk(w.db, `agent:worker-${p.id}`, { ticket: p.id, question: "Which vendor first?" });
  const s = situation(w);
  assert.match(s, new RegExp(`Proposals waiting on your decision: 1:\\n  - ${p.id}, 3h, proposes a change: "Split the vendor import"`));
  assert.match(s, /Workers' questions waiting on you: 1:\n {2}- ask-\w+ \(rd-\w+\), 0 min: Which vendor first\?/);
});
