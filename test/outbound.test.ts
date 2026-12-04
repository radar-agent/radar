// Nothing internal goes out (src/forge/outbound.ts, docs/plans/trackers.md). Radar's ids (rd-…, ask-…, f-…) reached
// PR titles and bodies, a trunk's PR body, branch names and commit messages; an instruction to leave them out leaked
// now and then. Everything sent to a forge is now checked where it all passes: the forge router and the push.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { checkedSince, internalIds, OutboundError, outbound, pushLeaks } from "../src/forge/outbound.ts";
import { ForgeRouter } from "../src/forge/router.ts";
import { stackedBody } from "../src/github/prs.ts";
import { run } from "../src/lib/run.ts";
import { FakeGitHub } from "./fakes.ts";
import { type World, world } from "./helpers.ts";

const dirs: string[] = [];
let w: World | null = null;
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  w?.cleanup();
  w = null;
});

test("Radar's ids are found; ordinary words that look a little like them aren't", () => {
  assert.deepEqual(internalIds("Fixes the leak (rd-vay3mk), see ask-49w41j and f-3k9x2p; again rd-vay3mk"), [
    "rd-vay3mk",
    "ask-49w41j",
    "f-3k9x2p",
  ]);
  assert.deepEqual(internalIds("use an f-string; a third-party rd-like thing; ENG-1234; #116; radar/hoist-acme-forms"), []);
});

test("the check refuses and says where, rather than cutting the id out", () => {
  assert.doesNotThrow(() =>
    outbound({ "the PR's title": "fix(search): honour includeArchived (ENG-1234)", "the PR's body": "Part of OPS-42." }),
  );
  assert.throws(
    () => outbound({ "the PR's title": "fix(rd-5b7f7d): honour includeArchived", "the PR's body": "Follows rd-ron0r9." }),
    (e: Error) =>
      e instanceof OutboundError &&
      /the PR's title \(rd-5b7f7d\); the PR's body \(rd-ron0r9\)/.test(e.message) &&
      /refer to the issue/.test(e.message),
  );
});

test("every PR write through the forge router is checked, on every forge; an edit only for what it rewrites", () => {
  const inner = new FakeGitHub();
  const router = new ForgeRouter(
    () => [],
    () => inner,
    inner,
  );
  const refused = (f: () => unknown) => assert.throws(f, OutboundError);
  refused(() =>
    router.openPr({ repositoryId: "R_1", base: "main", head: "radar/fix-login", title: "fix: login (rd-vay3mk)", body: "", draft: false }),
  );
  refused(() =>
    router.openPr({
      repositoryId: "R_1",
      base: "main",
      head: "radar/fix-login-vay3mk-rd-vay3mk",
      title: "fix: login",
      body: "",
      draft: false,
    }),
  );
  refused(() => router.reply("T_1", "Fixed in the next round; filed the rest as rd-d0h6yv."));
  refused(() => router.comment("PR_1", "Superseded by rd-ron0r9."));
  // A review of someone else's PR: the text the team sees most.
  refused(() =>
    router.review("PR_2", { event: "COMMENT", body: "Looks fine.", comments: [{ path: "a.ts", line: 3, body: "Same as f-9z1k2m." }] }),
  );
  refused(() => router.editPr("PR_1", { title: "fix(rd-5b7f7d): login" }));
  // An edit of the title alone doesn't judge a body it doesn't send (an old PR keeps what it says until rewritten).
  assert.doesNotThrow(() => router.editPr("PR_1", { title: "fix(auth): login" }));
});

test("a PR stacked on another open PR says so by number", () => {
  w = world();
  w.db
    .prepare(
      "INSERT INTO prs (key, owner, name, number, kind, repo, head_ref, url, state, created_at, updated_at) VALUES ('o/r#115','o','r',115,'ours',NULL,'radar/parent','https://github.com/o/r/pull/115','OPEN',1,1)",
    )
    .run();
  assert.equal(stackedBody(w.db, null, "radar/parent", "What changed."), "Stacked on #115: review and merge that first.\n\nWhat changed.");
  assert.equal(stackedBody(w.db, null, "radar/parent", "Builds on #115."), "Builds on #115.", "already said");
  assert.equal(stackedBody(w.db, null, "main", "What changed."), "What changed.");
});

// ---- pushes, on real repos: a remote, and a clone of it

function repos() {
  const remote = mkdtempSync(join(tmpdir(), "radar-out-remote-"));
  const dir = mkdtempSync(join(tmpdir(), "radar-out-clone-"));
  dirs.push(remote, dir);
  const git = (cwd: string, ...a: string[]) => {
    const r = run("git", ["-C", cwd, ...a]);
    if (!r.ok) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  git(dir, "remote", "add", "origin", remote);
  const commit = (file: string, body: string, msg: string) => {
    writeFileSync(join(dir, file), body);
    git(dir, "add", ".");
    git(dir, "commit", "-qm", msg);
  };
  commit("a.ts", "1\n", "base");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "fetch", "-q", "origin");
  return { dir, git: (...a: string[]) => git(dir, ...a), commit };
}

test("a push is refused for a new branch named with an id, or new commits that mention one", () => {
  const r = repos();
  r.git("switch", "-qc", "radar/fix-login-rd-vay3mk");
  r.commit("a.ts", "2\n", "fix(rd-vay3mk): login");
  const leaks = pushLeaks(r.dir, "origin", [{ src: "HEAD", dst: "refs/heads/radar/fix-login-rd-vay3mk" }]);
  assert.equal(leaks.length, 2);
  assert.match(leaks[0] as string, /the new branch's name radar\/fix-login-rd-vay3mk/);
  assert.match(leaks[1] as string, /commit [0-9a-f]{10} "fix\(rd-vay3mk\): login"/);
  r.git("switch", "-qc", "radar/fix-login", "main");
  r.commit("a.ts", "2\n", "fix(auth): login");
  assert.deepEqual(pushLeaks(r.dir, "origin", [{ src: "HEAD", dst: "refs/heads/radar/fix-login" }]), []);
});

test("a rebase of an open PR isn't refused for its old commits, or for the base's commits it brings in", () => {
  const r = repos();
  // The PR went out before the check, with an id in a commit message.
  r.git("switch", "-qc", "radar/old-pr");
  r.commit("b.ts", "1\n", "fix(rd-5b7f7d): the old way");
  r.git("push", "-q", "origin", "radar/old-pr");
  // Meanwhile main moves on, with a commit of its own that mentions an id (merged before the check, too).
  r.git("switch", "-q", "main");
  r.commit("c.ts", "1\n", "chore: tidy (rd-1y74qc)");
  r.git("push", "-q", "origin", "main");
  r.git("fetch", "-q", "origin");
  // The shepherd rebases the PR onto main: every commit gets a new SHA.
  r.git("switch", "-q", "radar/old-pr");
  r.git("rebase", "-q", "main");
  assert.deepEqual(pushLeaks(r.dir, "origin", [{ src: "HEAD", dst: "refs/heads/radar/old-pr" }]), [], "nothing new carries an id");
  // A new commit on top is judged.
  r.commit("b.ts", "2\n", "fix: answer review (f-3k9x2p)");
  const leaks = pushLeaks(r.dir, "origin", [{ src: "HEAD", dst: "refs/heads/radar/old-pr" }]);
  assert.equal(leaks.length, 1);
  assert.match(leaks[0] as string, /f-3k9x2p/);
});

test("a branch that exists in the repo or on its remote is taken: the next ticket gets -2", async () => {
  const { claim, createTicket } = await import("../src/tasks/tickets.ts");
  const { addRepo } = await import("../src/pool/pool.ts");
  w = world();
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 1 });
  run("git", ["-C", w.clone, "branch", "radar/fix-login"]);
  const t = createTicket(w.db, "t", { title: "Fix login", repo: repo.name });
  assert.equal(claim(w.db, "t", t.id, "w", 60_000).ticket.branch, "radar/fix-login-2");
});

test("commits written before the check began go out as they are: a trunk built up before it isn't stopped", () => {
  const r = repos();
  r.git("switch", "-qc", "radar/catalog--trunk");
  r.commit("d.ts", "1\n", "feat(catalog): book search (rd-5cmfbq)");
  const authored = Number(r.git("log", "-1", "--format=%at")) * 1000;
  r.commit("d.ts", "2\n", "feat(catalog): slice 2 (rd-d0h6yv)");
  const spec = [{ src: "HEAD", dst: "refs/heads/radar/catalog--trunk" }];
  assert.equal(pushLeaks(r.dir, "origin", spec).length, 2);
  // The check began after both were written.
  assert.deepEqual(pushLeaks(r.dir, "origin", spec, authored + 60_000), []);
});

test("when the check began is recorded once, at its first use", () => {
  w = world();
  const first = checkedSince(w.db);
  assert.equal(checkedSince(w.db), first);
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'outbound_check_started'").get() as { n: number }).n, 1);
});
