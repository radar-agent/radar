// Spending on the queue: which PRs Radar shepherds (a switch per PR, and for all at once), and who puts work on the
// queue (the lead and the person; workers propose).
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { situation } from "../src/context/situation.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { decide } from "../src/policy/policy.ts";
import { addRepo } from "../src/pool/pool.ts";
import { prGoneBeforeStart } from "../src/prs/closeout.ts";
import { getPr, setShepherd, syncPrs } from "../src/prs/prs.ts";
import { perform } from "../src/resources/registry.ts";
import { loadRole } from "../src/roles/roles.ts";
import { createTicket, getTicket, setStatus, type Ticket, waitsForWorker } from "../src/tasks/tickets.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const failing = (n: number, sha = "aaa111") => snap(n, { headSha: sha, checks: [{ name: "test", state: "fail", url: null }] });
function setup(prShepherd: "on" | "off" = "on", prReviews: "draft" | "off" = "draft") {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const gh = new FakeGitHub();
  const c = {
    db: w.db,
    home: w.home,
    cfg: { ...w.cfg, prPowers: "push-reply" as const, prShepherd, prReviews },
    log: consoleLogger("t", "off"),
    gh,
    slugOf: () => "acme/app",
  };
  return { gh, c };
}
const get = (id: string) => getTicket(w.db, id) as Ticket;
const ctx = (actor: string) => ({ db: w.db, home: w.home, cfg: w.cfg, log: consoleLogger("t", "off"), actor });

test("a PR switched off is read and shown but costs nothing; switched on, its next read queues the round", () => {
  const { gh, c } = setup();
  gh.set(failing(1));
  gh.set(failing(2));
  syncPrs(c);
  const round = getPr(w.db, "acme/app#1")?.ticket as string;
  assert.ok(waitsForWorker(get(round)), "its round waits for a worker");

  const off = setShepherd(w.db, "human:me", false, { keys: ["acme/app#1"] });
  assert.deepEqual(off, { changed: ["acme/app#1"], parked: [round] });
  assert.equal(get(round).status, "backlog", "the queued round goes back to the backlog");
  gh.set(failing(1, "bbb222"));
  syncPrs(c);
  assert.equal(get(round).status, "backlog", "no round while it's off");
  assert.match(JSON.parse(getPr(w.db, "acme/app#1")?.status ?? "{}").waiting, /not followed: 1 thing\(s\) to fix/);
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE stage = 'stepback'").get() as { n: number }).n, 0);

  setShepherd(w.db, "human:me", true, { keys: ["acme/app#1"] });
  syncPrs(c);
  assert.ok(waitsForWorker(get(round)), "on again: the next read queues it, though nothing on GitHub changed");
});

test("all at once, per repo, and where new PRs start", () => {
  const { gh, c } = setup("off");
  gh.set(failing(1));
  gh.set(failing(2));
  syncPrs(c);
  assert.equal(getPr(w.db, "acme/app#1")?.shepherd, 0, "new PRs start at prShepherd");
  assert.equal(getPr(w.db, "acme/app#1")?.ticket, null, "and nothing was queued");
  assert.deepEqual(setShepherd(w.db, "human:me", true, { all: true, repo: "clone" }).changed.sort(), ["acme/app#1", "acme/app#2"]);
  assert.deepEqual(setShepherd(w.db, "human:me", true, { all: true }).changed, [], "already on");
  assert.throws(() => setShepherd(w.db, "human:me", true, { keys: ["acme/app#9"] }), /doesn't follow acme\/app#9/);
});

test("the pr resource lists and patches the switch, for the CLI and the UI alike; workers can't flip it", () => {
  const { gh, c } = setup();
  gh.set(failing(1));
  syncPrs(c);
  const list = perform(ctx("human:me"), "pr", "list", { filter: {} }) as { id: string; shepherd: boolean; to_fix: number }[];
  assert.deepEqual(
    list.map((p) => [p.id, p.shepherd, p.to_fix]),
    [["acme/app#1", true, 1]],
  );
  const r = perform(ctx("human:me"), "pr", "patch", { id: "acme/app#1", input: { shepherd: "false" } }) as { shepherd: boolean };
  assert.equal(r.shepherd, false);
  assert.equal((perform(ctx("human:me"), "pr", "list", { filter: { shepherd: "false" } }) as unknown[]).length, 1);
  assert.throws(() => perform(ctx("human:me"), "pr", "patch", { id: "acme/app#1", input: { title: "x" } }), /pr.title is read-only/);

  const bash = (command: string) => ({ tool: "bash" as const, name: "Bash", input: { command }, cwd: "/tmp/slot" });
  for (const cmd of ["radar pr shepherd off acme/app#1", "radar patch pr acme/app#1 --shepherd false"]) {
    assert.equal(decide(bash(cmd), loadRole(w.home, "coder"), w.home).allow, false, cmd);
    assert.equal(decide(bash(cmd), loadRole(w.home, "lead"), w.home).allow, true, cmd);
  }
  assert.match(situation({ db: w.db, home: w.home, cfg: w.cfg }), /1 \(0 shepherded, 1 only watched\).*radar pr shepherd off/s);
});

test("a worker's follow-up is a proposal to the lead; only the lead or the person queue it", () => {
  setup();
  const parent = createTicket(w.db, "human:me", { title: "core work", repo: "clone" });
  assert.equal(parent.status, "todo", "the person queues directly");
  const worker = `agent:worker-${parent.id}`;
  const f = perform(ctx(worker), "ticket", "create", { input: { title: "polish the tooltip", discovered_from: parent.id } }) as {
    id: string;
  };
  const t = get(f.id);
  assert.equal(t.status, "backlog");
  assert.deepEqual([t.labels, t.assignee], [["proposed"], "lead"]);
  assert.throws(() => setStatus(w.db, worker, t.id, "todo"), /only the lead or the person puts work on the queue/);
  assert.throws(() => perform(ctx(worker), "ticket", "patch", { id: t.id, input: { status: "todo" } }), /only the lead or the person/);
  assert.match(situation({ db: w.db, home: w.home, cfg: w.cfg }), new RegExp(`Proposed follow-ups .*: 1: ${t.id} P2 "polish the tooltip"`));

  setStatus(w.db, "human:me via lead", t.id, "todo");
  assert.deepEqual([get(t.id).status, get(t.id).labels, get(t.id).assignee], ["todo", [], null], "queued, it's an ordinary ticket");
  assert.equal(createTicket(w.db, "agent:lead", { title: "x" }).status, "todo");
  assert.equal(createTicket(w.db, "conductor", { title: "a round" }).status, "todo", "Radar's own rounds still queue");
  assert.deepEqual(checkInvariants(w.db, 0, ["only-lead-queues"]), []);
});

test("review requests and our own PRs start at their own settings: reviews drafted, our PRs only watched, or the reverse", async () => {
  const { loadConfig } = await import("../src/lib/config.ts");
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const configPath = (h: { root: string }) => join(h.root, "config.json");
  const theirs = snap(7, { author: "adithya" });
  // Drafting reviews for you doesn't spend rounds on your own PRs.
  const a = setup("off", "draft");
  a.gh.set(failing(1));
  a.gh.asked.push(theirs);
  syncPrs(a.c);
  assert.equal(getPr(w.db, "acme/app#1")?.shepherd, 0, "ours: only watched");
  assert.equal(getPr(w.db, "acme/app#7")?.shepherd, 1, "a review request: a review is drafted");
  // A config that sets only prShepherd applies it to review requests too.
  writeFileSync(configPath(w.home), JSON.stringify({ prShepherd: "off" }));
  assert.equal(loadConfig(w.home).prReviews, "off");
  writeFileSync(configPath(w.home), JSON.stringify({ prShepherd: "off", prReviews: "draft" }));
  assert.equal(loadConfig(w.home).prReviews, "draft");
});

test("shepherding off is silent: a ready PR isn't announced, a stored off survives every read, and its merge isn't news", () => {
  const { gh, c } = setup();
  gh.set(snap(3));
  syncPrs(c);
  const settled = () => (w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'pr_settled'").get() as { n: number }).n;
  assert.equal(settled(), 1, "followed: green and waiting for a review is news");
  setShepherd(w.db, "human:me", false, { keys: ["acme/app#3"] });
  const from = (w.db.prepare("SELECT MAX(seq) AS s FROM events").get() as { s: number }).s;
  gh.set(snap(3, { reviewDecision: "APPROVED", headSha: "bbb222", updatedAt: "2026-11-27T11:00:00Z" }));
  syncPrs(c);
  assert.equal(settled(), 1, "not followed: ready to merge isn't announced");
  assert.equal(getPr(w.db, "acme/app#3")?.shepherd, 0, "a read doesn't switch it back on (prShepherd is on)");
  assert.match(JSON.parse(getPr(w.db, "acme/app#3")?.status ?? "{}").waiting, /^not followed: approved and green/);
  gh.set(snap(3, { state: "MERGED", headSha: "bbb222", updatedAt: "2026-11-27T12:00:00Z" }));
  syncPrs(c);
  const closed = w.db.prepare("SELECT payload FROM events WHERE kind = 'pr_closed'").get() as { payload: string };
  assert.equal(JSON.parse(closed.payload).followed, false);
  assert.deepEqual(
    leadEvents(w.db, from).items.map((i) => i.text),
    [],
    "nothing about it reaches the lead",
  );
});

test("before work tied to a PR starts: a closed PR's step-back doesn't start; a failed read starts the work anyway", () => {
  const { gh, c } = setup();
  gh.set(failing(4));
  syncPrs(c);
  const round = get(getPr(w.db, "acme/app#4")?.ticket as string);
  const warned: string[] = [];
  const log = { ...c.log, warn: (_e: string, m: string) => void warned.push(m) };
  gh.stateFails = true;
  assert.equal(prGoneBeforeStart({ db: w.db, gh, log }, "conductor", round), null, "a flaky API never stalls work");
  assert.match(warned[0] ?? "", /couldn't read acme\/app#4's state before starting/);
  gh.stateFails = false;
  assert.equal(prGoneBeforeStart({ db: w.db, gh, log }, "conductor", round), null, "still open: it starts");

  const back = createTicket(w.db, "conductor", {
    title: "Step back",
    repo: "clone",
    stage: "stepback",
    labels: ["stepback", "pr:acme/app#4"],
  });
  gh.set(snap(4, { state: "CLOSED" }));
  assert.deepEqual(prGoneBeforeStart({ db: w.db, gh, log }, "conductor", get(back.id)), { pr: "acme/app#4", state: "CLOSED" });
  assert.equal(get(back.id).status, "backlog");
  assert.equal(get(back.id).assignee, "lead");
  assert.equal(get(round.id).status, "cancelled", "the close-out cancels the round on a closed PR");
  assert.equal(get(round.id).close_reason, "acme/app#4 was closed");

  // Queued again by the lead after that: its decision, so it starts.
  setStatus(w.db, "agent:lead", back.id, "todo");
  assert.equal(prGoneBeforeStart({ db: w.db, gh, log }, "conductor", get(back.id)), null);
});

test("merged-pr-leaves-nothing-open catches a merged PR whose ticket was left open", () => {
  const { gh, c } = setup();
  gh.set(failing(5));
  syncPrs(c);
  const round = getPr(w.db, "acme/app#5")?.ticket as string;
  // A row marked merged by a path that ran no close-out.
  w.db.prepare("UPDATE prs SET state = 'MERGED' WHERE key = 'acme/app#5'").run();
  assert.deepEqual(
    checkInvariants(w.db, 0, ["merged-pr-leaves-nothing-open"]).map((b) => b.what),
    [`acme/app#5 was merged but ${round} (pr-round) is still in_progress`],
  );
  gh.set({ ...failing(5), state: "MERGED" });
  syncPrs(c);
  assert.equal(get(round).status, "done", "closed once the base build of its merge is green");
  assert.deepEqual(checkInvariants(w.db, 0, ["merged-pr-leaves-nothing-open"]), []);
});
