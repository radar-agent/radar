// Spending on the queue: which PRs Radar shepherds (a switch per PR, and for all at once), and who puts work on the
// queue (the lead and the person; workers propose). The incident: a weekend's run opened 200+ PRs and filled the
// queue with worker follow-ups, which took most of the spend, ahead of the core work.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { situation } from "../src/context/situation.ts";
import { checkInvariants } from "../src/evals/invariants.ts";
import { getPr, setShepherd, syncPrs } from "../src/github/prs.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { decide } from "../src/policy/policy.ts";
import { addRepo } from "../src/pool/pool.ts";
import { perform } from "../src/resources/registry.ts";
import { loadRole } from "../src/roles/roles.ts";
import { createTicket, getTicket, setStatus, type Ticket } from "../src/tasks/tickets.ts";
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
  assert.equal(get(round).status, "todo");

  const off = setShepherd(w.db, "human:me", false, { keys: ["acme/app#1"] });
  assert.deepEqual(off, { changed: ["acme/app#1"], parked: [round] });
  assert.equal(get(round).status, "backlog", "the queued round goes back to the backlog");
  gh.set(failing(1, "bbb222"));
  syncPrs(c);
  assert.equal(get(round).status, "backlog", "no round while it's off");
  assert.match(JSON.parse(getPr(w.db, "acme/app#1")?.status ?? "{}").waiting, /not shepherded: 1 thing\(s\) to fix/);
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE role = 'stepback'").get() as { n: number }).n, 0);

  setShepherd(w.db, "human:me", true, { keys: ["acme/app#1"] });
  syncPrs(c);
  assert.equal(get(round).status, "todo", "on again: the next read queues it, though nothing on GitHub changed");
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
  // An older config that only set prShepherd keeps what it chose for review requests too.
  writeFileSync(configPath(w.home), JSON.stringify({ prShepherd: "off" }));
  assert.equal(loadConfig(w.home).prReviews, "off");
  writeFileSync(configPath(w.home), JSON.stringify({ prShepherd: "off", prReviews: "draft" }));
  assert.equal(loadConfig(w.home).prReviews, "draft");
});
