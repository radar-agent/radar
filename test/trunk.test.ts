// Trunks (src/pool/trunk.ts): every way a trunk moves is a named command; each refuses rather than guesses; pushes
// follow the repo's trunk_push; rewrites need the person; a worker moves only the trunk its ticket owns.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { addRepo, lease, releaseSlot, updateRepo } from "../src/pool/pool.ts";
import {
  adoptTrunk,
  assignTrunk,
  createTrunk,
  landBranch,
  landOnTrunk,
  pullFastForward,
  pushFastForward,
  pushRebased,
  rebaseOntoBase,
  trunkStatus,
} from "../src/pool/trunk.ts";
import { adoptPr, getPr, pushPrFastForward } from "../src/prs/prs.ts";
import { claim, createTicket, getTicket, release, setStatus } from "../src/tasks/tickets.ts";
import { g, NO_BUDGET, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const as = (actor: string) => ({ db: w.db, home: w.home, cfg: { ...w.cfg, budget: NO_BUDGET }, log: w.pc.log, actor });
const person = () => as("human:me");
const lead = () => as("agent:lead");
const policy = { maxAttempts: 3, retryBaseMs: 1000 };

/** A ticket that lands locally on `trunk`, with one commit of its own, handed back for review. */
function finished(title: string, file: string, trunk = "ui-trunk"): string {
  const t = createTicket(w.db, "human:me", { title, repo: "clone", base: trunk, land: "local" });
  const { epoch } = claim(w.db, "conductor", t.id, `worker-${t.id}`, w.cfg.leaseMs);
  const slot = lease(w.pc, t.id, { deps: false });
  writeFileSync(join(slot.path, file), `${title}\n`);
  g(slot.path, "add", file);
  g(slot.path, "commit", "-qm", `feat: ${title}`);
  releaseSlot(w.pc, t.id);
  release(w.db, `agent:worker-${t.id}`, t.id, epoch, { to: "review" }, policy);
  return t.id;
}

/** The upstream's copy of a branch (the remote everything pushes to), or "" when it has none. */
const upstreamAt = (branch: string) => {
  try {
    return g(w.upstream, "rev-parse", "--verify", "-q", `refs/heads/${branch}`);
  } catch {
    return "";
  }
};

beforeEach(() => {
  addRepo(w.pc, { path: w.clone, pool_size: 2, push_remote: "origin" });
});

test("a trunk is made from the base, takes landed work (a done ticket's too, once), and says where it stands", () => {
  createTrunk(person(), "ui-trunk", "clone");
  assert.throws(() => createTrunk(person(), "main", "clone"), /base/);
  const a = finished("Account menu", "menu.txt");
  landOnTrunk(lead(), a);
  assert.equal(getTicket(w.db, a)?.status, "done");
  assert.throws(() => landOnTrunk(lead(), a), /already landed/);

  // Finished, then closed before anyone landed it (only with a reason: done is refused while it's unlanded): it can
  // still land.
  const b = finished("Settings page", "settings.txt");
  assert.throws(() => setStatus(w.db, "human:me", b, "done"), /haven't shipped.*radar land/);
  setStatus(w.db, "human:me", b, "done", { unshipped: "landing it by hand later" });
  landOnTrunk(lead(), b);
  assert.equal(g(w.clone, "show", "ui-trunk:settings.txt"), "Settings page");

  const s = trunkStatus(person(), "ui-trunk");
  assert.deepEqual(
    s.landed.map((l) => l.ticket),
    [a, b],
  );
  assert.equal(s.vsRemote, null, "not on the remote yet");
  assert.equal(s.vsBase.ahead, 2);
});

test("waiting to land: finished tickets with commits of their own, not a branch with nothing on it", () => {
  createTrunk(person(), "ui-trunk", "clone");
  const real = finished("Account menu", "menu.txt");
  const empty = createTicket(w.db, "human:me", { title: "Nothing to change", repo: "clone", base: "ui-trunk", land: "local" });
  const { epoch } = claim(w.db, "conductor", empty.id, `worker-${empty.id}`, w.cfg.leaseMs);
  lease(w.pc, empty.id, { deps: false });
  releaseSlot(w.pc, empty.id);
  release(w.db, `agent:worker-${empty.id}`, empty.id, epoch, { to: "review" }, policy);
  assert.ok(getTicket(w.db, empty.id)?.branch, "it has a branch");
  assert.deepEqual(
    trunkStatus(person(), "ui-trunk").waiting.map((x) => x.ticket),
    [real],
  );
});

test("an old branch with no live ticket lands with land-branch", () => {
  createTrunk(person(), "ui-trunk", "clone");
  g(w.clone, "switch", "-qc", "restored", "main");
  writeFileSync(join(w.clone, "old.txt"), "old\n");
  g(w.clone, "add", "old.txt");
  g(w.clone, "commit", "-qm", "feat: an old change");
  g(w.clone, "switch", "-q", "main");
  const r = landBranch(lead(), "restored", "ui-trunk");
  assert.equal(r.commits.length, 1);
  assert.equal(g(w.clone, "show", "ui-trunk:old.txt"), "old");
});

test("push-fast-forward: only when the remote is behind, only under fast-forward-after-land for agents, never over a diverged remote", () => {
  assert.equal(updateRepo(w.pc, "clone", {}).repo.trunk_push, "fast-forward-after-land", "the default: the lead pushes after landing");
  updateRepo(w.pc, "clone", { trunk_push: "ask" });
  createTrunk(person(), "ui-trunk", "clone");
  landOnTrunk(lead(), finished("Account menu", "menu.txt"));
  assert.throws(() => pushFastForward(lead(), "ui-trunk"), /trunk_push is ask: the person pushes/);
  const first = pushFastForward(person(), "ui-trunk");
  assert.equal(first.pushed, true);
  assert.equal(upstreamAt("ui-trunk"), g(w.clone, "rev-parse", "ui-trunk"));

  updateRepo(w.pc, "clone", { trunk_push: "fast-forward-after-land" });
  landOnTrunk(lead(), finished("Settings page", "settings.txt"));
  const second = pushFastForward(lead(), "ui-trunk");
  assert.equal(second.from, first.to, "a fast-forward from what the remote had");
  assert.equal(pushFastForward(lead(), "ui-trunk").pushed, false, "nothing new: nothing pushed");

  // Someone else pushes to the remote's trunk: the local one is behind, then diverged.
  g(w.upstream, "switch", "-q", "ui-trunk");
  writeFileSync(join(w.upstream, "theirs.txt"), "theirs\n");
  g(w.upstream, "add", "theirs.txt");
  g(w.upstream, "commit", "-qm", "theirs");
  g(w.upstream, "switch", "-q", "main");
  assert.throws(() => pushFastForward(lead(), "ui-trunk"), /ahead of this one.*pull-fast-forward/);
  pullFastForward(lead(), "ui-trunk");
  assert.equal(g(w.clone, "show", "ui-trunk:theirs.txt"), "theirs", "pulled, fast-forward");

  g(w.upstream, "switch", "-q", "ui-trunk");
  g(w.upstream, "commit", "-q", "--allow-empty", "-m", "theirs again");
  g(w.upstream, "switch", "-q", "main");
  landOnTrunk(lead(), finished("Profile page", "profile.txt"));
  assert.throws(() => pushFastForward(lead(), "ui-trunk"), /diverged.*commit\(s\) only here, 1 only there/);
  assert.throws(() => pullFastForward(lead(), "ui-trunk"), /diverged/);
});

test("rewriting a trunk needs the person: the lead only with an ask they answered yes, never while a ticket runs on it", () => {
  createTrunk(person(), "ui-trunk", "clone");
  landOnTrunk(lead(), finished("Account menu", "menu.txt"));
  pushFastForward(person(), "ui-trunk");
  const queued = finished("Settings page", "settings.txt");
  setStatus(w.db, "human:me", queued, "todo");
  // The base moves on.
  writeFileSync(join(w.upstream, "base.txt"), "new on main\n");
  g(w.upstream, "add", "base.txt");
  g(w.upstream, "commit", "-qm", "main moves");

  assert.throws(() => rebaseOntoBase(lead(), "ui-trunk"), /needs the person's yes/);
  const ask = (choice: number, question = "Rebase ui-trunk onto main and force-push it?") => {
    const id = `ask-${Math.random().toString(36).slice(2, 8)}`;
    w.db
      .prepare(
        "INSERT INTO asks (id, question, options, status, choice, asked_by, created_at, answered_by, answered_at) VALUES (?, ?, '[]', 'answered', ?, 'agent:lead', 0, 'human:me', 0)",
      )
      .run(id, question, choice);
    return id;
  };
  assert.throws(() => rebaseOntoBase(lead(), "ui-trunk", { ask: ask(1) }), /wasn't answered yes/);
  assert.throws(() => rebaseOntoBase(lead(), "ui-trunk", { ask: ask(0, "Rebase other-trunk?") }), /isn't about ui-trunk/);
  assert.throws(() => rebaseOntoBase(as("agent:worker-rd-x"), "ui-trunk", { ask: ask(0) }), /a worker never does it/);

  const running = createTicket(w.db, "human:me", { title: "Running", repo: "clone", base: "ui-trunk", land: "local" });
  const r1 = claim(w.db, "conductor", running.id, `worker-${running.id}`, w.cfg.leaseMs);
  assert.throws(() => rebaseOntoBase(lead(), "ui-trunk", { ask: ask(0) }), /running on ui-trunk/);
  release(w.db, "human:me", running.id, r1.epoch, { to: "cancelled" }, policy);

  const r = rebaseOntoBase(lead(), "ui-trunk", { ask: ask(0) });
  assert.equal(g(w.clone, "show", "ui-trunk:base.txt"), "new on main", "the trunk is on the new base");
  assert.deepEqual(
    r.tickets.map((t) => [t.ticket, t.ok]),
    [[queued, true]],
    "the queued ticket's branch moved with it",
  );
  assert.equal(g(w.clone, "merge-base", "--is-ancestor", "ui-trunk", getTicket(w.db, queued)?.branch as string), "");

  // The remote still has the old trunk: a fast-forward can't, push-rebased (the person's) does.
  assert.throws(() => pushFastForward(person(), "ui-trunk"), /diverged/);
  const pushed = pushRebased(person(), "ui-trunk");
  assert.equal(upstreamAt("ui-trunk"), pushed.to);
  assert.equal(g(w.clone, "rev-parse", "ui-trunk"), pushed.to, "the local trunk matches what was pushed");
});

test("adopt: the trunk becomes a branch rebased elsewhere, pushed with a lease; it never drops commits landed since", () => {
  createTrunk(person(), "ui-trunk", "clone");
  landOnTrunk(lead(), finished("Account menu", "menu.txt"));
  pushFastForward(person(), "ui-trunk");
  const old = upstreamAt("ui-trunk");
  // main moves, touching the same file: the rebase conflicts, and a worker resolves it on its branch.
  writeFileSync(join(w.upstream, "menu.txt"), "main's menu\n");
  g(w.upstream, "add", "menu.txt");
  g(w.upstream, "commit", "-qm", "main moves");
  g(w.clone, "fetch", "-q", "origin");
  assert.throws(() => rebaseOntoBase(person(), "ui-trunk"), /doesn't rebase cleanly/);
  g(w.clone, "switch", "-qc", "radar/rebase-ui", "origin/main");
  writeFileSync(join(w.clone, "menu.txt"), "Account menu, on main's\n");
  g(w.clone, "add", "menu.txt");
  g(w.clone, "commit", "-qm", "feat: Account menu");
  g(w.clone, "switch", "-q", "main");

  const ask = (q: string) => {
    const id = `ask-${Math.random().toString(36).slice(2, 8)}`;
    w.db
      .prepare(
        "INSERT INTO asks (id, question, options, status, choice, asked_by, created_at, answered_by, answered_at) VALUES (?, ?, '[]', 'answered', 0, 'agent:lead', 0, 'human:me', 0)",
      )
      .run(id, q);
    return id;
  };
  assert.throws(() => adoptTrunk(lead(), "ui-trunk", "radar/rebase-ui"), /needs the person's yes/);
  assert.throws(
    () => adoptTrunk(as("agent:worker-rd-x"), "ui-trunk", "radar/rebase-ui", { ask: ask("Push the rebased ui-trunk?") }),
    /a worker never does it/,
  );
  assert.throws(() => adoptTrunk(lead(), "ui-trunk", "nope", { ask: ask("Push the rebased ui-trunk?") }), /no commit nope/);

  // Something landed on the local trunk after the worker branched: adopting would drop it.
  landOnTrunk(lead(), finished("Settings page", "settings.txt"));
  assert.throws(
    () => adoptTrunk(lead(), "ui-trunk", "radar/rebase-ui", { ask: ask("Push the rebased ui-trunk?") }),
    /1 commit\(s\) here, not on origin, that radar\/rebase-ui doesn't have \(\w+ feat: Settings page\)/,
  );
  g(w.clone, "update-ref", "refs/heads/ui-trunk", old); // put the local trunk back to what's on the remote

  // The person's standing yes for the repo: no ask needed, and still never a worker.
  updateRepo(w.pc, "clone", { trunk_push: "rewrite-with-lease" });
  assert.throws(() => adoptTrunk(as("agent:worker-rd-x"), "ui-trunk", "radar/rebase-ui"), /a worker never does it/);
  const r = adoptTrunk(lead(), "ui-trunk", "radar/rebase-ui");
  assert.equal(r.from, old);
  assert.equal(upstreamAt("ui-trunk"), g(w.clone, "rev-parse", "radar/rebase-ui"), "the remote's trunk is the worker's rebase");
  assert.equal(g(w.clone, "rev-parse", "ui-trunk"), r.to, "and so is the local one");
  assert.equal(g(w.clone, "show", "ui-trunk:menu.txt"), "Account menu, on main's");
});

test("a worker moves only the trunk its ticket owns, and pushes it only under fast-forward-after-land", () => {
  createTrunk(person(), "ui-trunk", "clone");
  createTrunk(person(), "other-trunk", "clone");
  const owner = createTicket(w.db, "human:me", { title: "Land the UI work", repo: "clone" });
  const worker = as(`agent:worker-${owner.id}`);
  g(w.clone, "switch", "-qc", "restored", "main");
  g(w.clone, "commit", "-q", "--allow-empty", "-m", "feat: restored");
  g(w.clone, "switch", "-q", "main");
  assert.throws(() => landBranch(worker, "restored", "ui-trunk"), /doesn't own ui-trunk/);
  assert.throws(() => assignTrunk(worker, owner.id, "ui-trunk"), /lead's or the person's/);
  assignTrunk(lead(), owner.id, "ui-trunk");
  landBranch(worker, "restored", "ui-trunk");
  assert.throws(() => landBranch(worker, "restored", "other-trunk"), /doesn't own other-trunk/);
  updateRepo(w.pc, "clone", { trunk_push: "ask" });
  assert.throws(() => pushFastForward(worker, "ui-trunk"), /trunk_push is ask/);
  updateRepo(w.pc, "clone", { trunk_push: "fast-forward-after-land" });
  assert.equal(pushFastForward(worker, "ui-trunk").pushed, true);
  assert.throws(() => pushFastForward(worker, "other-trunk"), /doesn't own other-trunk/);
  assert.throws(() => pushRebased(worker, "ui-trunk"), /a worker never does it/);
});

test("a PR's branch takes new commits by fast-forward, and refuses one that would rewrite it", () => {
  // A PR branch on the remote, as Radar opened it.
  g(w.clone, "switch", "-qc", "radar/rd-pr", "main");
  writeFileSync(join(w.clone, "pr.txt"), "one\n");
  g(w.clone, "add", "pr.txt");
  g(w.clone, "commit", "-qm", "feat: one");
  g(w.clone, "push", "-q", "origin", "radar/rd-pr");
  const head = g(w.clone, "rev-parse", "HEAD");
  adoptPr(w.db, "human:me", { owner: "acme", name: "app", number: 5 }, "clone");
  w.db.prepare("UPDATE prs SET head_ref = 'radar/rd-pr', head_sha = ? WHERE key = 'acme/app#5'").run(head);
  const c = { db: w.db, cfg: { ...w.cfg, prPowers: "push-reply" as const }, home: w.home };
  const repo = { ...(w.db.prepare("SELECT * FROM repos WHERE name = 'clone'").get() as object) } as never;

  writeFileSync(join(w.clone, "pr.txt"), "one\ntwo\n");
  g(w.clone, "commit", "-qam", "feat: two");
  const sha = pushPrFastForward(c, "agent:worker-rd-pr", getPr(w.db, "acme/app#5")!, w.clone, repo);
  assert.equal(upstreamAt("radar/rd-pr"), sha);

  g(w.clone, "commit", "-q", "--amend", "-m", "feat: two, reworded");
  assert.throws(() => pushPrFastForward(c, "agent:worker-rd-pr", getPr(w.db, "acme/app#5")!, w.clone, repo), /push-rebased/);
  assert.equal(upstreamAt("radar/rd-pr"), sha, "the remote is untouched");
  g(w.clone, "switch", "-q", "main");
});

test("which agent may run which trunk command", async () => {
  const { decide } = await import("../src/policy/policy.ts");
  const { loadRole } = await import("../src/roles/roles.ts");
  const can = (role: string, cmd: string) =>
    decide({ tool: "bash", name: "Bash", input: { command: cmd }, cwd: "/tmp" }, loadRole(w.home, role), w.home).allow;
  assert.equal(can("lead", "radar trunk push-fast-forward ui-trunk"), true);
  assert.equal(can("lead", "radar trunk rebase-onto-base ui-trunk --ask ask-1"), true, "allowed to try: the code checks the ask");
  assert.equal(can("coder", "radar trunk push-fast-forward ui-trunk"), true, "allowed to try: the code checks the ticket owns it");
  assert.equal(can("coder", "radar trunk push-rebased ui-trunk"), false);
  assert.equal(can("coder", "radar trunk land rd-1"), false);
  assert.equal(can("coder", "radar trunk status ui-trunk"), true);
  assert.equal(can("reviewer", "radar trunk land-branch x --onto ui-trunk"), false);
  assert.equal(can("coder", "radar trunk land-branch x --onto ui-trunk"), true, "not mistaken for radar trunk land");
  assert.equal(can("coder", "git push origin ui-trunk"), false, "raw pushes stay refused");
});
