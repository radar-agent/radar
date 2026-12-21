// What's actionable on a PR (src/prs/findings.ts), asking reviewers to look again once their requested changes are
// addressed (src/prs/rerequest.ts), the merge queue, and the forges' side of both.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { resolve } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { event } from "../src/data/db.ts";
import { stepBackSince } from "../src/data/queries/prs.ts";
import type { PrRef, PrSnap, Review, Thread } from "../src/forge/forge.ts";
import { GhCli, GitHubError, mergeQuery } from "../src/forge/github/github.ts";
import { ForgeRouter } from "../src/forge/router.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setClock } from "../src/lib/time.ts";
import { addRepo } from "../src/pool/pool.ts";
import { actionable, type Ledger } from "../src/prs/findings.ts";
import { getPr, PrError, type PrRow, prStates, prStatus, syncPrs } from "../src/prs/prs.ts";
import { rerequestReview } from "../src/prs/rerequest.ts";
import { claim, getTicket, release, type Ticket, waitsForWorker } from "../src/tasks/tickets.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  setClock(Temporal.Instant.from("2026-12-10T09:00:00Z").epochMilliseconds);
  w = world();
});
afterEach(() => {
  setClock(null);
  w.cleanup();
});

const ALL = ["reviews", "checks", "conflicts"] as const;
const review = (author: string, id: string, commit = "h1", body = "Handle the empty list."): Review => ({
  id,
  author,
  state: "CHANGES_REQUESTED",
  body,
  at: "2026-12-10T08:00:00Z",
  commit,
  trusted: true,
});
const thread = (id: string, by: string, answered: boolean, o: Partial<Thread> = {}): Thread => ({
  id,
  path: "src/list.ts",
  line: 4,
  isResolved: false,
  isOutdated: false,
  comments: [
    { id: `${id}a`, author: by, body: "This breaks on an empty list.", url: "", at: "", trusted: true },
    ...(answered ? [{ id: `${id}b`, author: "me", body: "Guarded, with a test for it.", url: "", at: "", trusted: true }] : []),
  ],
  ...o,
});
const worked = (...keys: string[]): Ledger => new Map(keys.map((k) => [k, { rounds: 1, disposition: null }]));

// ------------------------------------------------------------------------------------------------- what's actionable
test("actionable: a review a round worked on, pushed since, every thread answered, waits on its reviewer; nothing for a round", () => {
  const p = snap(1, {
    headSha: "h2",
    reviewDecision: "CHANGES_REQUESTED",
    reviews: [review("alice", "R1")],
    threads: [thread("T1", "alice", true)],
  });
  const a = actionable(p, "me", worked("review:R1"), [...ALL]);
  assert.deepEqual(a.items, []);
  assert.equal(a.reviews[0]?.addressed, true);
  assert.deepEqual(a.awaits, { on: "rereview", reviewers: ["alice"] });
});

test("actionable: a review is still work before a round ran on it, with a thread of theirs open, or with no push since", () => {
  const p = (o: Partial<PrSnap>) => snap(1, { headSha: "h2", reviewDecision: "CHANGES_REQUESTED", reviews: [review("alice", "R1")], ...o });
  assert.deepEqual(
    actionable(p({ threads: [thread("T1", "alice", true)] }), "me", new Map(), [...ALL]).items.map((i) => i.key),
    ["review:R1"],
    "no round ran on it",
  );
  const open = actionable(p({ threads: [thread("T1", "alice", false)] }), "me", worked("review:R1"), [...ALL]);
  assert.deepEqual(
    open.items.map((i) => i.key),
    ["thread:T1:T1a"],
    "her thread still waits on an answer",
  );
  assert.equal(open.awaits, null);
  const same = actionable(p({ headSha: "h1", threads: [thread("T1", "alice", true)] }), "me", worked("review:R1"), [...ALL]);
  assert.deepEqual(
    same.items.map((i) => i.key),
    ["review:R1"],
    "nothing pushed since her review",
  );
  const escalated: Ledger = new Map([["review:R1", { rounds: 2, disposition: "escalated" }]]);
  assert.equal(
    actionable(p({ threads: [thread("T1", "alice", true)] }), "me", escalated, [...ALL]).reviews[0]?.addressed,
    false,
    "escalated: the lead's to decide, not hers to re-read",
  );
});

test("actionable: a bot's addressed review isn't waiting on a person; a conflict still is work; the merge queue holds everything", () => {
  const bot = snap(1, { headSha: "h2", reviews: [review("coderabbitai[bot]", "R9")], threads: [] });
  const b = actionable(bot, "me", worked("review:R9"), [...ALL]);
  assert.equal(b.reviews[0]?.addressed, true);
  assert.equal(b.awaits, null, "a bot re-reviews by itself");

  const conflicted = snap(1, {
    headSha: "h2",
    mergeable: "CONFLICTING",
    mergeState: "DIRTY",
    reviews: [review("alice", "R1")],
    threads: [thread("T1", "alice", true)],
  });
  const c = actionable(conflicted, "me", worked("review:R1"), [...ALL]);
  assert.deepEqual(
    c.items.map((i) => i.kind),
    ["conflict"],
    "a rebase is a round's to do",
  );
  assert.equal(c.awaits, null);

  const queued = actionable(snap(1, { queued: true, checks: [{ name: "lint", state: "fail", url: null }] }), "me", new Map(), [...ALL]);
  assert.deepEqual(queued.items, [], "a push would take it out of the queue");
  assert.deepEqual(queued.awaits, { on: "merge-queue" });
});

// ------------------------------------------------------------------------------------------------- the follower
function setup(o: { rerequest?: "on" | "off"; powers?: "push-reply" | "push" } = {}) {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const gh = new FakeGitHub();
  const c = {
    db: w.db,
    home: w.home,
    cfg: { ...w.cfg, prPowers: o.powers ?? ("push-reply" as const), prRerequest: o.rerequest ?? ("on" as const) },
    log: consoleLogger("t", "off"),
    gh,
    slugOf: () => "acme/app",
  };
  return { gh, c };
}
const runRound = (id: string) => {
  const { epoch } = claim(w.db, "conductor", id, "w", 60_000);
  release(w.db, `agent:worker-${id}`, id, epoch, { to: "review" });
};
const row = (n = 1) => getPr(w.db, `acme/app#${n}`) as PrRow;
const asked = (o: Partial<PrSnap> = {}) =>
  snap(1, {
    headSha: "h1",
    reviewDecision: "CHANGES_REQUESTED",
    reviews: [review("alice", "R1")],
    threads: [thread("T1", "alice", false)],
    ...o,
  });
/** alice's review, after a round fixed it, pushed and answered her thread. */
const fixed = (o: Partial<PrSnap> = {}) =>
  asked({ headSha: "h2", updatedAt: "2026-12-10T10:00:00Z", threads: [thread("T1", "alice", true)], ...o });
function roundThenFixed(gh: FakeGitHub, c: Parameters<typeof syncPrs>[0], o: Partial<PrSnap> = {}) {
  gh.set(asked());
  syncPrs(c);
  runRound(row().ticket as string);
  gh.set(fixed(o));
  syncPrs(c);
}

test("once everything alice asked for is addressed, her review is re-requested once, with what changed, and the PR settles on her", () => {
  const { gh, c } = setup();
  roundThenFixed(gh, c);
  assert.deepEqual(gh.requested, [{ pr: "acme/app#1", logins: ["alice"] }]);
  assert.match(gh.comments[0]?.body ?? "", /Re-requesting a review from alice/);
  assert.match(gh.comments[0]?.body ?? "", /`src\/list\.ts:4`: Guarded, with a test for it\./);
  assert.match(gh.comments[0]?.body ?? "", /`h1\.\.h2`/);
  const s = prStatus(row());
  assert.equal(s?.settled, true);
  assert.deepEqual(s?.awaits, { on: "rereview", reviewers: ["alice"] });
  assert.deepEqual(s?.rereview, [{ reviewer: "alice", requested: true }]);
  assert.match(s?.waiting ?? "", /changes addressed: waiting on alice to review again/);
  assert.ok(prStates(row()).includes("awaiting-rereview"));
  assert.ok(!prStates(row()).includes("changes-requested"), "nothing she asked for is left undone");
  assert.ok(!waitsForWorker(getTicket(w.db, row().ticket as string) as Ticket), "no round queued for her review");

  // Later reads, GitHub still listing her as requested or not: never a second time for the same review.
  for (const at of ["11:00", "12:00"]) {
    gh.set(fixed({ updatedAt: `2026-12-10T${at}:00Z`, reviewRequested: [] }));
    syncPrs(c);
  }
  assert.equal(gh.requested.length, 1);
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'pr_waiting'").get()?.n, 1, "one wait, recorded once");
  const news = leadEvents(w.db, 0).items.map((i) => i.text);
  assert.ok(news.some((t) => /re-requested alice's review on acme\/app#1/.test(t)));

  // She requests changes again: a new review, worked like any.
  gh.set(
    fixed({
      headSha: "h2",
      updatedAt: "2026-12-10T13:00:00Z",
      reviews: [review("alice", "R1"), review("alice", "R2", "h2", "Also the null case.")],
    }),
  );
  syncPrs(c);
  assert.deepEqual(
    prStatus(row())?.items.map((i) => i.key),
    ["review:R2"],
  );
  assert.ok(waitsForWorker(getTicket(w.db, row().ticket as string) as Ticket), "a round on her new review waits for a worker");
});

test("no re-request while a round is pending, when it's switched off, without the power to reply, or on a forge that can't", () => {
  const pending = setup();
  pending.gh.set(asked());
  syncPrs(pending.c);
  runRound(row().ticket as string);
  // Fixed, but lint fails now: a round is queued for it, and its push may still change what she'd see.
  pending.gh.set(fixed({ checks: [{ name: "lint", state: "fail", url: null }] }));
  syncPrs(pending.c);
  assert.ok(waitsForWorker(getTicket(w.db, row().ticket as string) as Ticket), "a round waits for a worker");
  assert.deepEqual(pending.gh.requested, []);
  w.cleanup();

  for (const o of [{ rerequest: "off" as const }, { powers: "push" as const }]) {
    w = world();
    const { gh, c } = setup(o);
    roundThenFixed(gh, c);
    assert.deepEqual(gh.requested, [], JSON.stringify(o));
    assert.equal(prStatus(row())?.awaits?.on, "rereview", "it still waits on her, and says so");
    assert.deepEqual(prStatus(row())?.rereview, [{ reviewer: "alice", requested: false }]);
    w.cleanup();
  }

  w = world();
  const { gh, c } = setup();
  const cant = Object.assign(Object.create(gh), { requestReview: undefined }) as FakeGitHub;
  roundThenFixed(gh, { ...c, gh: cant });
  assert.deepEqual(gh.requested, []);
  assert.throws(() => rerequestReview({ ...c, gh: cant }, "agent:lead", row(), ["alice"]), /can't re-request a review/);
});

test("a forge that refuses is recorded once and not asked again for the same review", () => {
  const { gh, c } = setup();
  let tries = 0;
  gh.requestReview = () => {
    tries++;
    throw new GitHubError("GitHub POST requested_reviewers: Reviews may only be requested from collaborators (HTTP 422)");
  };
  roundThenFixed(gh, c);
  gh.set(fixed({ updatedAt: "2026-12-10T11:00:00Z" }));
  syncPrs(c);
  assert.equal(tries, 1);
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'pr_rerequest_failed'").get()?.n, 1);
  assert.deepEqual(gh.comments, [], "no comment says it was re-requested");
});

test("radar pr rerequest: the lead asks anyone by hand, and the event says who asked", () => {
  const { gh, c } = setup();
  gh.set(asked());
  syncPrs(c);
  assert.deepEqual(rerequestReview(c, "agent:lead", row(), null), ["alice"], "by default, everyone who requested changes");
  assert.deepEqual(rerequestReview(c, "agent:lead", row(), ["bob"]), ["bob"]);
  assert.deepEqual(
    gh.requested.map((r) => r.logins),
    [["alice"], ["bob"]],
  );
  const by = w.db.prepare("SELECT json_extract(payload, '$.by') AS by FROM events WHERE kind = 'pr_rerequested'").all() as { by: string }[];
  assert.deepEqual(
    by.map((r) => r.by),
    ["agent:lead", "agent:lead"],
  );
  assert.throws(
    () => rerequestReview({ ...c, cfg: { ...c.cfg, prPowers: "push" } }, "agent:lead", row(), null),
    (e: Error) => e instanceof PrError && /prPowers/.test(e.message),
  );
});

test("the merge queue: no round touches a queued PR, it settles in the queue, and its wait starts the step-back count afresh", () => {
  const { gh, c } = setup();
  gh.set(snap(1, { reviewDecision: "APPROVED", queued: true, threads: [thread("T7", "coderabbitai[bot]", false)] }));
  syncPrs(c);
  const s = prStatus(row());
  assert.equal(row().ticket, null, "no round");
  assert.equal(s?.settled, true);
  assert.equal(s?.waiting, "in the merge queue");
  assert.ok(prStates(row()).includes("merge-queue"));
  const waited = w.db.prepare("SELECT at FROM events WHERE kind = 'pr_waiting'").get() as { at: number };
  assert.equal(stepBackSince(w.db, "acme/app#1"), waited.at);
});

test("invariant stepback-not-waiting-on-people: a step-back counting rounds from before the PR last waited on people", () => {
  const { gh, c } = setup();
  gh.set(asked());
  syncPrs(c);
  event(w.db, "conductor", "pr_waiting", null, { pr: "acme/app#1", on: "rereview", key: "rereview:alice=R1", head: "h2" });
  event(w.db, "conductor", "pr_stepback", null, { pr: "acme/app#1", why: "3 rounds without converging", ticket: "rd-x" });
  assert.deepEqual(
    checkInvariants(w.db, 0, ["stepback-not-waiting-on-people"]).map((v) => v.what),
    ["acme/app#1 stepped back (3 rounds without converging) with 0 round(s) run since it waited only on people; needs 3"],
  );
});

// ------------------------------------------------------------------------------------------------- the forges
test("GitHub: a re-request is a review request to the reviewer; the merge queue is read with mergeability, and an old server without it still reads", () => {
  class Gh extends GhCli {
    calls: { method: string; path: string; body?: unknown }[] = [];
    queries: string[] = [];
    queue = true;
    protected override rest(method: string, path: string, body?: unknown) {
      this.calls.push({ method, path, body });
      return {};
    }
    protected override graphql(query: string) {
      this.queries.push(query);
      if (!this.queue && query.includes("isInMergeQueue"))
        throw new GitHubError("GitHub: Field 'isInMergeQueue' doesn't exist on type 'PullRequest'");
      return {
        t0: { pullRequest: { mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", ...(this.queue ? { isInMergeQueue: true } : {}) } },
      };
    }
  }
  const pr: PrRef = { owner: "acme", name: "app", number: 7 };
  const gh = new Gh({ bin: "gh-not-run" });
  gh.requestReview(pr, ["alice"]);
  assert.deepEqual(gh.calls, [{ method: "POST", path: "repos/acme/app/pulls/7/requested_reviewers", body: { reviewers: ["alice"] } }]);
  assert.deepEqual(gh.mergeability([pr]).get("acme/app#7"), { mergeable: "MERGEABLE", mergeState: "CLEAN", queued: true });

  const old = new Gh({ bin: "gh-not-run" });
  old.queue = false;
  assert.deepEqual(old.mergeability([pr]).get("acme/app#7"), { mergeable: "MERGEABLE", mergeState: "CLEAN" });
  old.mergeability([pr]);
  assert.equal(old.queries.filter((q) => q.includes("isInMergeQueue")).length, 1, "asked once, then never again");
  assert.match(mergeQuery([pr]), /isInMergeQueue/);
});

test("the router sends a re-request to the PR's own forge, and one that can't says so", () => {
  const fake = new FakeGitHub();
  const router = new ForgeRouter(
    () => [],
    () => fake,
    fake,
  );
  router.requestReview({ owner: "acme", name: "app", number: 3 }, ["alice"]);
  assert.deepEqual(fake.requested, [{ pr: "acme/app#3", logins: ["alice"] }]);
  const cant = Object.assign(Object.create(fake), { requestReview: undefined, host: "git.example.test" }) as FakeGitHub;
  const r2 = new ForgeRouter(
    () => [],
    () => cant,
    cant,
  );
  assert.throws(
    () => r2.requestReview({ owner: "acme", name: "app", number: 3 }, ["alice"]),
    /git\.example\.test can't re-request a review/,
  );
});

test("radar pr rerequest: takes the PR and a login in either form, and only a followed PR; a worker only its own", () => {
  const found = resolve(commands(), ["pr", "rerequest", "acme/app#404", "@alice"]);
  assert.equal(found?.command.name, "pr rerequest");
  const run = (actor: string, pos: string[]) =>
    found?.command.run({ db: w.db, home: w.home, cfg: w.cfg, actor, log: consoleLogger("t", "off") } as never, { pos, flags: new Map() });
  assert.throws(() => run("human:me", ["acme/app#404", "alice"]), /Radar doesn't follow acme\/app#404/);
  assert.throws(() => run("agent:worker-rd-1", ["acme/app#404"]), /a worker acts only on its own ticket's PR/);
  assert.throws(() => run("human:me", ["alice"]), /no ticket here/, "a bare login is the reviewer, not a PR");
});
