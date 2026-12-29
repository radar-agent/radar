// Requesting the person's review on other people's PRs that nobody is reviewing (src/prs/unreviewed.ts): which PRs
// qualify, the follower's own requests, the command, and what each forge says about who is on a PR.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { requestReview } from "../src/cli/commands/pr/request-review.ts";
import { event } from "../src/data/db.ts";
import type { OthersPr, PrRef } from "../src/forge/forge.ts";
import { GiteaForge } from "../src/forge/gitea/gitea.ts";
import { GhCli, othersQuery } from "../src/forge/github/github.ts";
import { ForgeRouter } from "../src/forge/router.ts";
import { leadEvents } from "../src/lead/wake.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { setClock } from "../src/lib/time.ts";
import { addRepo } from "../src/pool/pool.ts";
import { askForReviews, PrWatcher } from "../src/prs/follow.ts";
import { adoptPr, dropPr, dryRunSync, getPr, type ReviewDraft, submitReview, syncPrs } from "../src/prs/prs.ts";
import { whyNot } from "../src/prs/unreviewed.ts";
import { getTicket } from "../src/tasks/tickets.ts";
import { FakeGitHub, snap } from "./fakes.ts";
import { type World, world } from "./helpers.ts";

const at = (s: string) => Temporal.Instant.from(s).epochMilliseconds;
let w: World;
beforeEach(() => {
  setClock(at("2026-12-10T09:00:00Z"));
  w = world();
});
afterEach(() => {
  setClock(null);
  w.cleanup();
});

const other = (number: number, o: Partial<OthersPr> = {}): OthersPr => ({
  owner: "acme",
  name: "app",
  number,
  url: `https://github.com/acme/app/pull/${number}`,
  title: `Change ${number}`,
  author: { login: "sam" },
  trusted: true,
  isDraft: false,
  createdAt: "2026-12-10T08:00:00Z",
  viewer: "me",
  reviewers: [],
  ...o,
});

/** GitHub with other people's PRs: requesting the person's review puts the PR on their list. */
class Gh extends FakeGitHub {
  others: OthersPr[] = [];
  refuses = false;
  othersPrs(_repos: string[]) {
    return this.others;
  }
  override requestReview(pr: PrRef, logins: string[]) {
    if (this.refuses) throw new Error("HTTP 403: must have write access");
    super.requestReview(pr, logins);
    this.asked.push(snap(pr.number, { author: "sam", headRef: "sam/thing", reviewRequested: logins }));
  }
}
function setup(prUnreviewed: "request" | "off" = "request") {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const gh = new Gh();
  const c = { db: w.db, home: w.home, cfg: { ...w.cfg, prUnreviewed }, log: consoleLogger("t", "off"), gh, slugOf: () => "acme/app" };
  return { gh, c };
}

test("whyNot: only a ready PR by someone with standing that no person is on; an app on it doesn't count", () => {
  assert.equal(whyNot(w.db, other(1)), null);
  assert.equal(whyNot(w.db, other(1, { reviewers: [{ login: "copilot", bot: true }, { login: "coderabbitai" }] })), null);
  for (const [o, why] of [
    [{ reviewers: [{ login: "alice" }, { login: "copilot", bot: true }] }, /alice is already on it/],
    [{ reviewers: [{ login: "me" }] }, /already requested or given/],
    [{ author: { login: "me" } }, /your own/],
    [{ author: { login: "dependabot", bot: true } }, /a bot/],
    [{ author: { login: "renovate[bot]" } }, /a bot/],
    [{ trusted: false }, /no standing in the repo/],
    [{ isDraft: true }, /draft/],
  ] as [Partial<OthersPr>, RegExp][])
    assert.match(whyNot(w.db, other(1, o)) ?? "", why);
});

test("the follower requests the person's review once, tells the lead, and the next read queues a drafted review", async () => {
  const { gh, c } = setup();
  gh.others = [other(5), other(6, { reviewers: [{ login: "alice" }] })];
  await new PrWatcher(c).tick();
  assert.deepEqual(gh.requested, [{ pr: "acme/app#5", logins: ["me"] }]);
  assert.match(
    leadEvents(w.db, 0)
      .items.map((i) => i.text)
      .join("\n"),
    /requested the person's review on acme\/app#5 by sam/,
  );

  syncPrs(c);
  const row = getPr(w.db, "acme/app#5");
  assert.equal(row?.kind, "review");
  assert.equal(getTicket(w.db, row?.ticket as string)?.stage, "pr-review");
});

test("a person who takes themselves off isn't put back, and a refusal is said once and not retried", () => {
  const { gh, c } = setup();
  gh.others = [other(5)];
  askForReviews(c);
  askForReviews(c);
  assert.equal(gh.requested.length, 1);

  gh.others = [other(7)];
  gh.refuses = true;
  assert.deepEqual(askForReviews(c), []);
  gh.refuses = false;
  assert.deepEqual(askForReviews(c), []);
  assert.match(
    leadEvents(w.db, 0)
      .items.map((i) => i.text)
      .join("\n"),
    /couldn't request the person's review on acme\/app#7: HTTP 403/,
  );
});

test("a new PR gets 15 minutes for its author to name someone, and older ones aren't asked about", () => {
  const { gh, c } = setup();
  gh.others = [other(1, { createdAt: "2026-12-10T08:50:00Z" }), other(2, { createdAt: "2026-12-01T08:00:00Z" })];
  assert.deepEqual(askForReviews(c), []);
  setClock(at("2026-12-10T09:06:00Z"));
  assert.deepEqual(askForReviews(c), ["acme/app#1"]);
});

test("only PRs opened after the setting was switched on; off, none", () => {
  const { gh, c } = setup();
  event(w.db, "human:me", "config_updated", null, { changes: { prUnreviewed: ["off", "request"] } });
  gh.others = [other(1), other(2, { createdAt: "2026-12-10T09:01:00Z" })];
  setClock(at("2026-12-10T10:00:00Z"));
  assert.deepEqual(askForReviews({ ...c, cfg: { ...c.cfg, prUnreviewed: "off" } }), []);
  assert.deepEqual(askForReviews(c), ["acme/app#2"]);
});

test("a list that can't be read doesn't fail the read, and a dry run requests nothing", async () => {
  const { gh, c } = setup();
  gh.others = [other(5)];
  dryRunSync(c);
  assert.deepEqual(gh.requested, []);
  gh.othersPrs = () => {
    throw new Error("HTTP 502");
  };
  assert.ok(await new PrWatcher(c).tick());
});

test("radar pr request-review: asks by hand with the setting off, refuses what doesn't qualify, and isn't a worker's", () => {
  const { gh, c } = setup("off");
  gh.others = [
    other(1, { createdAt: "2026-11-01T08:00:00Z" }),
    other(2, { reviewers: [{ login: "alice" }] }),
    other(3, { trusted: false }),
  ];
  const run = (actor: string, ...pos: string[]) => requestReview({ ...c, actor } as never, { pos, flags: new Map() } as never, gh);
  assert.throws(() => run("agent:worker-rd-1", "acme/app#1"), /the lead's or the person's/);
  assert.throws(() => run("agent:lead", "acme/app#2"), /alice is already on it/);
  assert.throws(() => run("human:me", "acme/app#3"), /no standing/);
  assert.throws(() => run("human:me", "acme/app#9"), /isn't an open, ready PR/);
  assert.throws(() => run("human:me", "else/where#1"), /isn't one of Radar's repos/);
  assert.equal(run("agent:lead"), 0, "with no PR, it lists them");
  assert.deepEqual(gh.requested, []);
  run("agent:lead", "acme/app#1");
  assert.deepEqual(gh.requested, [{ pr: "acme/app#1", logins: ["me"] }]);
});

test("radar pr request-review <pr> <login>: anyone's review on any open PR, within prPowers, by the lead or the person", () => {
  const { gh, c } = setup("off");
  gh.set(snap(1));
  gh.set(snap(2, { state: "MERGED" }));
  const run = (actor: string, pos: string[], cfg = c.cfg) =>
    requestReview({ ...c, cfg, actor } as never, { pos, flags: new Map() } as never, gh);
  run("agent:lead", ["acme/app#1", "@alice"]);
  assert.deepEqual(gh.requested, [{ pr: "acme/app#1", logins: ["alice"] }]);
  assert.throws(() => run("agent:lead", ["acme/app#2", "alice"]), /is merged/);
  assert.throws(() => run("agent:worker-rd-1", ["acme/app#1", "alice"]), /the lead's or the person's/);
  assert.throws(() => run("agent:lead", ["acme/app#1", "alice"], { ...c.cfg, prPowers: "push" }), /isn't allowed to reply/);
});

test("dropping an adopted PR undoes the adoption: the next read reviews it, and the review can be given", () => {
  const { gh, c } = setup("off");
  const theirs = snap(9, { author: "sam", headRef: "sam/thing", reviewRequested: ["me"], mergeable: "CONFLICTING", mergeState: "DIRTY" });
  gh.set(theirs);
  adoptPr(w.db, "human:me", theirs, "clone");
  syncPrs(c);
  const round = getPr(w.db, "acme/app#9")?.ticket as string;
  assert.equal(getTicket(w.db, round)?.stage, "pr-round");

  dropPr(w.db, c.cfg, "human:me", "acme/app#9");
  assert.equal(getTicket(w.db, round)?.status, "cancelled", "no round goes to their branch");
  gh.asked = [theirs];
  syncPrs(c);
  const row = getPr(w.db, "acme/app#9");
  assert.equal(row?.kind, "review");
  assert.notEqual(row?.ticket, round);
  assert.equal(getTicket(w.db, row?.ticket as string)?.stage, "pr-review");
  const draft: ReviewDraft = { event: "COMMENT", body: "Looks right.", comments: [] };
  assert.match(submitReview(c, "agent:lead", row as NonNullable<typeof row>, draft), /drafted/);
});

// ------------------------------------------------------------------------------------------------- the forges
test("GitHub: people and apps on a PR, asked or already reviewed, are told apart; teams are left out; pages are followed", () => {
  const node = (number: number, o: object = {}) => ({
    number,
    url: "",
    title: "t",
    isDraft: false,
    createdAt: "2026-12-10T08:00:00Z",
    author: { __typename: "User", login: "sam" },
    authorAssociation: "MEMBER",
    headRepositoryOwner: { login: "acme" },
    repository: { name: "app", owner: { login: "acme" } },
    reviewRequests: { nodes: [] },
    latestReviews: { nodes: [] },
    ...o,
  });
  class Paged extends GhCli {
    queries: string[] = [];
    protected override graphql(query: string) {
      this.queries.push(query);
      const second = query.includes('after: "c1"');
      const nodes = second
        ? [node(2, { authorAssociation: "NONE", headRepositoryOwner: { login: "stranger" } })]
        : [
            node(1, {
              reviewRequests: { nodes: [{ requestedReviewer: { login: "alice" } }, { requestedReviewer: {} }] },
              latestReviews: {
                nodes: [
                  { author: { __typename: "Bot", login: "copilot" } },
                  { author: { __typename: "User", login: "sam" } },
                  { author: null },
                ],
              },
            }),
          ];
      return { viewer: { login: "me" }, search: { pageInfo: { hasNextPage: !second, endCursor: "c1" }, nodes } };
    }
  }
  const gh = new Paged({ bin: "gh-not-run" });
  const [a, b] = gh.othersPrs(["acme/app"]);
  assert.deepEqual(a?.reviewers, [
    { login: "alice", bot: false },
    { login: "copilot", bot: true },
  ]);
  assert.equal(a?.trusted, true);
  assert.equal(b?.trusted, false);
  assert.equal(gh.queries.length, 2);
  const q = othersQuery({ repos: ["acme/app"], since: "2026-12-10T00:00:00Z", first: 5, after: null });
  assert.match(q, /draft:false -author:@me .*created:>=2026-12-10T00:00:00Z repo:acme\/app/);
});

test("Forgejo and Gitea: reviewers come from requests and reviews, and only a branch in the repo is trusted", () => {
  const pr = (number: number, login: string, from: string) => ({
    number,
    user: { login },
    created_at: "2026-12-10T08:00:00Z",
    head: { repo: { owner: { login: from } } },
    requested_reviewers: number === 1 ? [{ login: "alice" }] : null,
  });
  class Fj extends GiteaForge {
    override api(_m: string, path: string) {
      if (path === "/user") return { login: "me" };
      if (path.includes("/reviews")) return path.includes("/pulls/1/") ? [{ state: "COMMENT", user: { login: "bob" } }] : [];
      return [pr(1, "sam", "acme"), pr(2, "zed", "zed"), pr(3, "me", "acme")];
    }
  }
  const got = new Fj({ host: "git.example.test", token: "t", kind: "forgejo" }).othersPrs(["acme/app"]);
  assert.deepEqual(
    got.map((p) => [p.number, p.trusted, p.reviewers.map((r) => r.login)]),
    [
      [1, true, ["alice", "bob"]],
      [2, false, []],
    ],
  );
});

test("the router asks each repo's forge, and one that can't list them is passed over", () => {
  const gh = new Gh();
  gh.others = [other(1)];
  const router = (f: FakeGitHub) =>
    new ForgeRouter(
      () => [],
      () => f,
      f,
    );
  assert.equal(router(gh).othersPrs(["acme/app"]).length, 1);
  assert.deepEqual(router(new FakeGitHub()).othersPrs(["acme/app"]), []);
});
