// Work that lands locally: never pushed, no PR, landed on a local trunk with `radar land`.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { howTo } from "../src/conductor/worker.ts";
import { event } from "../src/data/db.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { decide } from "../src/policy/policy.ts";
import { landTicket } from "../src/pool/land.ts";
import { addRepo, lease, releaseSlot, updateRepo } from "../src/pool/pool.ts";
import { landing, pushTicketBranch } from "../src/pool/repos.ts";
import { unshipped } from "../src/pool/ship.ts";
import { createPr, openTicketPr } from "../src/prs/prs.ts";
import { loadRole } from "../src/roles/roles.ts";
import { createStream, deleteStream } from "../src/tasks/streams.ts";
import { claim, createTicket, getTicket, patchTicket, relate, type Ticket } from "../src/tasks/tickets.ts";
import { FakeGitHub } from "./fakes.ts";
import { g, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const TRUNK = "radar/ui--trunk";
/** The repo, with a local trunk two commits ahead of main (one already pushed, one landed locally). */
function setup() {
  g(w.clone, "remote", "add", "fork", w.upstream);
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 2, push_remote: "fork", push_on: "review" });
  g(w.clone, "switch", "-q", "-c", TRUNK);
  writeFileSync(join(w.clone, "trunk.txt"), "one\n");
  g(w.clone, "commit", "-qam", "x", "--allow-empty");
  g(w.clone, "add", "-A");
  g(w.clone, "commit", "-qm", "feat(ui): trunk starts");
  g(w.clone, "push", "-q", "origin", TRUNK);
  g(w.clone, "fetch", "-q", "origin");
  writeFileSync(join(w.clone, "trunk.txt"), "one\ntwo\n");
  g(w.clone, "commit", "-qam", "feat(ui): landed locally, not pushed");
  g(w.clone, "switch", "-q", "main");
  return repo;
}
const get = (id: string) => getTicket(w.db, id) as Ticket;
/** A worker's run: claim, lease a checkout (cut from the base), commit `file`, release. */
function work(t: Ticket, file: string, body = `${file}\n`): string {
  claim(w.db, "conductor", t.id, "w", 600_000);
  const slot = lease(w.pc, t.id);
  writeFileSync(join(slot.path, file), body);
  g(slot.path, "add", "-A");
  g(slot.path, "commit", "-qm", `feat(ui): ${file}`);
  releaseSlot(w.pc, t.id);
  w.db.prepare("UPDATE tickets SET status = 'review', claimed_by = NULL WHERE id = ?").run(t.id);
  return slot.path;
}

test("a ticket says how it lands; its epic, its lane or the repo answer when it doesn't", () => {
  const repo = setup();
  const epic = createTicket(w.db, "agent:lead", { title: "UI stack", type: "epic", land: "local" });
  const child = createTicket(w.db, "agent:lead", { title: "a button", repo: repo.name });
  relate(w.db, "agent:lead", epic.id, child.id, "parent_of");
  assert.deepEqual(landing(w.db, repo, get(child.id)), { land: "local", from: `epic ${epic.id}` });
  patchTicket(w.db, "agent:lead", child.id, { land: "pr" });
  assert.equal(landing(w.db, repo, get(child.id)).land, "pr", "the ticket's own word wins");
  const loose = createTicket(w.db, "agent:lead", { title: "Design system: header", repo: repo.name });
  assert.equal(landing(w.db, repo, loose).land, "pr");
  createStream(w.db, "t", 3, "ui", { checkouts: { [repo.name]: 1 }, match: { titles: ["Design system"] }, land: "local" });
  assert.deepEqual(landing(w.db, repo, loose), { land: "local", from: "stream ui" });
  deleteStream(w.db, "t", "ui");
  const whole = updateRepo(w.pc, repo.name, { land: "local" }).repo;
  assert.deepEqual(landing(w.db, whole, createTicket(w.db, "t", { title: "x", repo: repo.name })), { land: "local", from: "repo clone" });
  // A ticket whose base is its own branch (a PR's rounds) has nothing to land on, whatever anything above it says.
  const round = createTicket(w.db, "t", { title: "PR #7: a fix", repo: repo.name, base: "radar/a-fix", land: "local" });
  w.db.prepare("UPDATE tickets SET branch = 'radar/a-fix' WHERE id = ?").run(round.id);
  assert.deepEqual(landing(w.db, whole, get(round.id)), { land: "pr", from: "its own branch, radar/a-fix" });
  assert.throws(() => patchTicket(w.db, "t", child.id, { land: "remote" as never }), /land is pr or local/);
});

test("a local ticket starts from the local trunk, is never pushed, opens no PR, and is told so", () => {
  const repo = setup();
  const t = createTicket(w.db, "agent:lead", { title: "ui specs on Node 25", repo: repo.name, base: TRUNK, land: "local" });
  const slot = work(t, "spec.txt");
  assert.equal(g(slot, "show", `${get(t.id).branch}~1:trunk.txt`), "one\ntwo", "cut from the local trunk, which is ahead of origin's copy");
  assert.deepEqual(
    pushTicketBranch(w.pc, get(t.id), "review", () => assert.fail("a local ticket is never pushed")),
    { pushed: false, why: `it lands locally (ticket ${t.id})` },
  );
  assert.equal(g(w.clone, "ls-remote", "fork", `refs/heads/${get(t.id).branch}`), "", "nothing reached the remote");
  const gh = new FakeGitHub();
  const c = {
    db: w.db,
    home: w.home,
    cfg: { ...w.cfg, prPowers: "push-reply" as const },
    gh,
    slugOf: () => "acme/app",
    log: consoleLogger("t", "off"),
    checkout: <T>(_id: string, fn: (cwd: string) => T): T => fn(w.clone),
  };
  w.db.prepare("UPDATE tickets SET status = 'in_progress', claimed_by = 'w1' WHERE id = ?").run(t.id);
  assert.throws(
    () => createPr(c, "agent:worker-x", { ticket: get(t.id), repo, cwd: w.clone, title: "x", body: "y", draft: false }),
    /lands locally \(ticket .*\): it's never pushed and opens no PR/,
  );
  assert.throws(() => openTicketPr(c, "agent:worker-x", { ticket: get(t.id), repo, cwd: w.clone, draft: false }), /lands locally/);
  assert.equal(gh.created.length, 0);

  const told = howTo(get(t.id), slot, true, false, "/d", undefined, { land: "local", from: `ticket ${t.id}`, onto: TRUNK, pushes: true });
  assert.match(told, /never pushed and opens no pull request/);
  assert.match(told, new RegExp(`radar land ${t.id}\` puts your commits on ${TRUNK.replace("/", "\\/")}`));
  assert.doesNotMatch(told, /PR opens itself|Radar pushes on hand-back|write the pull request/);
  const pr = howTo(get(t.id), slot, true, false, "/d", undefined, { land: "pr", from: "repo clone", onto: "main", pushes: false });
  assert.match(pr, /PR opens itself/);
  assert.doesNotMatch(pr, /Radar pushes on hand-back/, "a repo that never pushes doesn't claim to");
});

test("radar land cherry-picks the ticket's own commits onto the trunk, not master's, and pushes nothing", () => {
  const repo = setup();
  // Cut from main, with main having moved on since the trunk was cut.
  writeFileSync(join(w.upstream, "master-only.txt"), "m\n");
  g(w.upstream, "add", "-A");
  g(w.upstream, "commit", "-qm", "feat: on master only");
  g(w.clone, "fetch", "-q", "origin");
  const t = createTicket(w.db, "agent:lead", { title: "Design system: web storage off", repo: repo.name, land: "local" });
  work(t, "vitest.txt");
  const remoteBefore = g(w.clone, "ls-remote", "origin");
  const r = landTicket(w.db, "agent:lead", t.id, { onto: TRUNK });
  assert.equal(r.commits.length, 1, "only the ticket's commit, not master's");
  assert.equal(g(w.clone, "log", "-1", "--format=%s", TRUNK), "feat(ui): vitest.txt");
  assert.equal(g(w.clone, "show", `${TRUNK}:vitest.txt`), "vitest.txt");
  assert.throws(() => g(w.clone, "show", `${TRUNK}:master-only.txt`), "master's commit stayed off the trunk");
  assert.equal(get(t.id).status, "done");
  assert.match(get(t.id).close_reason ?? "", /landed on radar\/ui--trunk .*not pushed/);
  assert.equal(g(w.clone, "ls-remote", "origin"), remoteBefore, "the remote didn't move");
  assert.doesNotMatch(g(w.clone, "worktree", "list"), /radar-land-/, "the throwaway worktree is gone");
});

test("landing onto a trunk someone has checked out fast-forwards it there; a conflict or a dirty tree changes nothing", () => {
  const repo = setup();
  const a = createTicket(w.db, "agent:lead", { title: "a", repo: repo.name, base: TRUNK, land: "local" });
  work(a, "trunk.txt", "one\ntwo\nmine\n");
  const b = createTicket(w.db, "agent:lead", { title: "b", repo: repo.name, base: TRUNK, land: "local" });
  work(b, "trunk.txt", "one\ntwo\ntheirs\n");
  g(w.clone, "switch", "-q", TRUNK);
  landTicket(w.db, "agent:lead", a.id);
  assert.equal(g(w.clone, "rev-parse", "HEAD"), g(w.clone, "rev-parse", TRUNK), "the checked-out trunk moved with its working tree");
  const before = g(w.clone, "rev-parse", TRUNK);
  assert.throws(
    () => landTicket(w.db, "agent:lead", b.id),
    /doesn't apply cleanly on radar\/ui--trunk: conflicts in trunk.txt. Nothing changed/,
  );
  assert.equal(g(w.clone, "rev-parse", TRUNK), before);
  assert.equal(get(b.id).status, "review");
  writeFileSync(join(w.clone, "trunk.txt"), "dirty\n");
  const c2 = createTicket(w.db, "agent:lead", { title: "c", repo: repo.name, base: TRUNK, land: "local" });
  work(c2, "c.txt");
  assert.throws(() => landTicket(w.db, "agent:lead", c2.id), /checked out at .* with uncommitted changes/);
  assert.equal(g(w.clone, "rev-parse", TRUNK), before);
});

test("radar land refuses PR tickets and running ones; only the lead and the person land", () => {
  const repo = setup();
  const t = createTicket(w.db, "agent:lead", { title: "x", repo: repo.name });
  work(t, "x.txt");
  assert.throws(() => landTicket(w.db, "agent:lead", t.id, { onto: TRUNK }), /lands as a pull request \(repo clone\)/);
  const running = createTicket(w.db, "t", { title: "y", repo: repo.name, land: "local" });
  claim(w.db, "conductor", running.id, "w", 60_000);
  assert.throws(() => landTicket(w.db, "agent:lead", running.id), /is being worked on/);
  const coder = loadRole(w.home, "coder");
  const lead = loadRole(w.home, "lead");
  const bash = (command: string) => ({ tool: "bash" as const, name: "Bash", input: { command }, cwd: "/tmp/slot" });
  assert.equal(decide(bash(`radar land ${t.id}`), coder, w.home).allow, false);
  assert.equal(decide(bash(`radar land ${t.id}`), lead, w.home).allow, true);
});

test("invariant local-stays-local: a push or a PR for local work is flagged", () => {
  const repo = setup();
  const t = createTicket(w.db, "agent:lead", { title: "Design system: storage", repo: repo.name });
  createStream(w.db, "t", 3, "ui", { checkouts: { [repo.name]: 1 }, match: { titles: ["Design system"] }, land: "local" });
  event(w.db, "agent:worker-x", "pr_created", t.id, { pr: "acme/app#112", branch: "radar/x" });
  const v = checkInvariants(w.db, 0, ["local-stays-local"]);
  assert.equal(v.length, 1);
  assert.match(v[0]?.what ?? "", /opened acme\/app#112 though it lands locally \(stream ui\)/);
});

test("invariant landing-is-local-work: Radar's landing step on a PR's round is flagged; a relabelled ticket isn't", () => {
  const repo = updateRepo(w.pc, setup().name, { land: "local" }).repo;
  const round = createTicket(w.db, "conductor", { title: "PR #7: a fix", repo: repo.name, base: "radar/a-fix" });
  w.db.prepare("UPDATE tickets SET branch = 'radar/a-fix' WHERE id = ?").run(round.id);
  event(w.db, "radar", "land_failed", round.id, { why: "radar/a-fix has no commits that radar/a-fix doesn't already have" });
  const local = createTicket(w.db, "agent:lead", { title: "Design system: header", repo: repo.name, base: TRUNK });
  event(w.db, "radar", "landed", local.id, { onto: TRUNK, commits: ["abc"] });
  const later = createTicket(w.db, "agent:lead", { title: "Design system: footer", repo: repo.name, base: TRUNK });
  event(w.db, "radar", "landed", later.id, { onto: TRUNK, commits: ["def"] });
  patchTicket(w.db, "agent:lead", later.id, { land: "pr" });
  const v = checkInvariants(w.db, 0, ["landing-is-local-work"]);
  assert.deepEqual(
    v.map((x) => x.what),
    [`Radar tried to land ${round.id} (land_failed), which lands as a pull request (its own branch, radar/a-fix)`],
  );
});

test("invariant done-is-shipped: a ticket landed on a trunk other than its base is landed, not stranded", () => {
  const repo = setup();
  // Filed without --base (its base is main), but its branch sits on the trunk, where it lands.
  const t = createTicket(w.db, "agent:lead", { title: "Design system: a refused output", repo: repo.name, land: "local" });
  claim(w.db, "conductor", t.id, "w", 600_000);
  const slot = lease(w.pc, t.id);
  g(slot.path, "reset", "-q", "--hard", TRUNK);
  writeFileSync(join(slot.path, "harvest.txt"), "harvest\n");
  g(slot.path, "add", "-A");
  g(slot.path, "commit", "-qm", "fix(ui): a harvest closes on its added plant");
  releaseSlot(w.pc, t.id);
  w.db.prepare("UPDATE tickets SET status = 'review', claimed_by = NULL WHERE id = ?").run(t.id);
  assert.ok((unshipped(w.db, get(t.id))?.commits.length ?? 0) > 1, "before it lands: its commit and the trunk's, measured from main");
  landTicket(w.db, "agent:lead", t.id, { onto: TRUNK });
  assert.equal(unshipped(w.db, get(t.id)), null, "landed is shipped");
  assert.deepEqual(checkInvariants(w.db, 0, ["done-is-shipped"]), []);
});

test("landing works on a machine with no git identity (a fresh worker machine, a CI runner): Radar commits as itself", () => {
  const repo = setup();
  const t = createTicket(w.db, "agent:lead", { title: "No identity here", repo: repo.name, land: "local" });
  work(t, "ident.txt");
  // As a Linux box with no name set: git refuses to make up a committer.
  const saved = { ...process.env };
  for (const k of ["GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "EMAIL"]) delete process.env[k];
  Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.useConfigOnly", GIT_CONFIG_VALUE_0: "true" });
  try {
    landTicket(w.db, "agent:lead", t.id, { onto: TRUNK });
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
  assert.equal(
    g(w.clone, "log", "-1", "--format=%s|%cn|%an", TRUNK),
    "feat(ui): ident.txt|Radar|t",
    "Radar commits; the author stays the worker's",
  );
  assert.equal(get(t.id).status, "done");
});
