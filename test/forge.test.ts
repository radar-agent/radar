// The forge interface (src/forge/): which forge a repo's PRs are on, Forgejo's review comments as threads, and the router
// that sends each repo's calls to its own forge.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Forge, type PollResult, type PrRef, type PrSnap, prKey, RESOLVED_MARK } from "../src/forge/forge.ts";
import { GiteaForge, threadsOf, WIP } from "../src/forge/gitea/gitea.ts";
import { GhCli } from "../src/forge/github/github.ts";
import { entryFor, type ForgeHost, forgeProblem, forgeRepoOf } from "../src/forge/hosts.ts";
import { ForgeRouter } from "../src/forge/router.ts";
import { FakeGitHub, snap } from "./fakes.ts";

const noGhe = { knownHosts: () => [] as string[], resolve: (a: string) => (a === "github.com-work" ? "github.com" : a) };

test("a repo's forge comes from its remote: GitHub by default, a connected host by its kind", () => {
  const forges: ForgeHost[] = [
    { host: "git.home.lan", kind: "forgejo", url: "http://git.home.lan:3000", secret: "FORGEJO_TOKEN" },
    { host: "127.0.0.1:3917", kind: "forgejo", secret: "T" },
    { host: "gitlab.example.com", kind: "gitlab", secret: "GITLAB_TOKEN" },
    { host: "github.com", kind: "github", user: "work-me", owners: ["acme"] },
  ];
  assert.deepEqual(forgeRepoOf("git@github.com:me/app.git", forges, noGhe), {
    host: "github.com",
    kind: "github",
    owner: "me",
    name: "app",
    slug: "me/app",
    entry: null,
  });
  assert.equal(
    forgeRepoOf("git@github.com-work:acme/app.git", forges, noGhe)?.entry?.user,
    "work-me",
    "an ssh alias, and the account for that owner",
  );
  assert.equal(
    forgeRepoOf("https://ghe.corp.example/acme/app", forges, { knownHosts: () => ["ghe.corp.example"] })?.kind,
    "github",
    "GitHub Enterprise: a host gh is logged in to",
  );
  assert.equal(
    forgeRepoOf("ssh://git@git.home.lan:2222/team/app.git", forges, noGhe)?.kind,
    "forgejo",
    "ssh on its own port matches the host",
  );
  assert.equal(
    forgeRepoOf("http://127.0.0.1:3917/radar-bot/app.git", forges, noGhe)?.host,
    "127.0.0.1:3917",
    "a web remote on a port matches host:port",
  );
  assert.deepEqual(forgeRepoOf("git@gitlab.example.com:group/sub/app.git", forges, noGhe)?.slug, "group/sub/app", "GitLab's nested groups");
  assert.equal(forgeRepoOf("git@git.unknown.example:o/r.git", forges, noGhe), null, "a host nobody connected");
  assert.equal(forgeRepoOf("/srv/git/app.git", forges, noGhe), null);
  assert.equal(
    entryFor(
      [
        { host: "github.com", kind: "github", user: "a" },
        { host: "github.com", kind: "github", user: "b", owners: ["acme"] },
      ],
      "github.com",
      "Acme",
    )?.user,
    "b",
    "an owner's entry beats the host's",
  );
});

test("a connected host is checked: its kind, a token's vault name, an account only on GitHub", () => {
  assert.equal(forgeProblem({ host: "git.home.lan", kind: "forgejo", secret: "FORGEJO_TOKEN" }), null);
  assert.match(forgeProblem({ host: "git.home.lan", kind: "forgejo" }) ?? "", /needs secret/);
  assert.match(forgeProblem({ host: "git.home.lan", kind: "bitbucket", secret: "X" }) ?? "", /kind is one of/);
  assert.match(forgeProblem({ host: "git.home.lan", kind: "forgejo", secret: "X", user: "me" }) ?? "", /for GitHub hosts/);
  assert.match(forgeProblem({ host: "https://nope/x y", kind: "github" }) ?? "", /host is a host name/);
});

test("Forgejo's review comments become threads by file and line; Radar's marker or a resolver resolves one", () => {
  const pr = { owner: "o", name: "r", number: 7 };
  const c = (id: number, at: string, path: string, line: number, body: string, user = "alice", extra = {}) => ({
    id,
    created_at: at,
    path,
    position: line,
    body,
    user: { login: user },
    html_url: `u${id}`,
    commit_id: "h1",
    ...extra,
  });
  const threads = threadsOf(
    pr,
    [
      c(3, "2026-12-01T10:02:00Z", "a.ts", 4, "Done.", "radar-bot"),
      c(1, "2026-12-01T10:00:00Z", "a.ts", 4, "Rename this."),
      c(2, "2026-12-01T10:01:00Z", "b.ts", 9, "Typo."),
      c(4, "2026-12-01T10:03:00Z", "b.ts", 9, `Resolved. ${RESOLVED_MARK}`, "radar-bot"),
      c(5, "2026-12-01T10:04:00Z", "c.ts", 1, "Old line.", "alice", { position: 0, original_position: 1, commit_id: "h0" }),
      c(6, "2026-12-01T10:05:00Z", "d.ts", 2, "Fixed upstream.", "alice", { resolver: { login: "alice" } }),
    ],
    "h1",
  );
  const at = (p: string) => threads.find((t) => t.path === p);
  assert.deepEqual(
    at("a.ts")?.comments.map((x) => x.id),
    ["1", "3"],
    "oldest first, one thread per file and line",
  );
  assert.equal(at("a.ts")?.isResolved, false);
  assert.equal(at("a.ts")?.id, "th:o/r#7:1:4:a.ts", "the id carries the PR, the first comment, the line and the file");
  assert.equal(at("b.ts")?.isResolved, true, "Radar's marker");
  assert.equal(at("c.ts")?.isOutdated, true, "made on another commit, its line gone");
  assert.equal(at("d.ts")?.isResolved, true, "the forge's own resolver");
  assert.ok(WIP.test("WIP: x") && WIP.test("[WIP] x") && WIP.test("Draft: x") && !WIP.test("Wipe the cache"));
});

/** A forge that only answers for its own repos, with ids of its own. */
class Other extends FakeGitHub {
  override readonly kind = "forgejo" as const;
  override readonly host = "git.home.lan";
  acted: string[] = [];
  override poll(q: { repos: string[]; tracked: PrRef[] }): PollResult {
    const p = super.poll(q);
    return { ...p, viewer: "bot", rate: { ...p.rate, remaining: 1 } };
  }
  override reply(id: string) {
    this.acted.push(`reply ${id}`);
  }
  override closePr(id: string) {
    this.acted.push(`close ${id}`);
  }
}

test("the router asks each forge about its own repos, merges what they say, and sends each action back to the right one", () => {
  const github = new FakeGitHub();
  const home = new Other();
  github.set(snap(1));
  home.set(
    snap(2, {
      owner: "team",
      name: "svc",
      id: "pr:team/svc#2",
      threads: [{ id: "th:team/svc#2:5:3:a.ts", path: "a.ts", line: 3, isResolved: false, isOutdated: false, comments: [] }],
    }),
  );
  home.asked = [snap(3, { owner: "team", name: "svc", author: "bot" }), snap(4, { owner: "team", name: "svc", author: "carol" })];
  const repos = [
    { host: "github.com", kind: "github" as const, owner: "acme", name: "app", slug: "acme/app", entry: null },
    {
      host: "git.home.lan",
      kind: "forgejo" as const,
      owner: "team",
      name: "svc",
      slug: "team/svc",
      entry: { host: "git.home.lan", kind: "forgejo" as const, secret: "T" },
    },
  ];
  const r = new ForgeRouter(
    () => repos,
    () => home as unknown as Forge,
    github,
  );
  const p = r.poll({ repos: ["acme/app", "team/svc"], tracked: [] });
  assert.deepEqual(p.ours.map(prKey).sort(), ["acme/app#1", "team/svc#2"]);
  assert.equal(p.viewer, "me", "github.com's viewer");
  assert.deepEqual(
    p.reviewRequests.map((x) => x.number),
    [4],
    "a review request is someone else's PR, by each forge's own idea of who you are",
  );
  const mine = p.ours.find((x) => x.number === 2) as PrSnap;
  assert.equal(mine.id, "git.home.lan@pr:team/svc#2", "another forge's ids carry its key");
  assert.equal(p.ours.find((x) => x.number === 1)?.id, "PR_1", "github.com's stay as they were");
  assert.equal(p.rate.remaining, 4990, "the budget is GitHub's: other forges report none");

  const [full] = r.details([{ owner: "team", name: "svc", number: 2 }]);
  assert.equal(full?.threads[0]?.id, "git.home.lan@th:team/svc#2:5:3:a.ts", "a full read's thread ids carry the key too");
  r.reply(full?.threads[0]?.id as string, "ok");
  r.closePr(mine.id);
  r.closePr("PR_1");
  assert.deepEqual(home.acted, ["reply th:team/svc#2:5:3:a.ts", "close pr:team/svc#2"]);
  assert.deepEqual(github.closed, ["PR_1"]);
  assert.equal(r.forRepo("team", "svc"), home);
  assert.equal(r.forRepo("someone", "else"), github, "a PR from a repo Radar doesn't know: github.com");

  const opened = r.openPr({
    ...r.repoForPr("team", "svc", "radar/rd-9"),
    repositoryId: r.repoForPr("team", "svc", "radar/rd-9").id,
    base: "main",
    head: "radar/rd-9",
    title: "t",
    body: "b",
    draft: false,
  });
  assert.match(opened.id, /^git\.home\.lan@/, "a PR opened on the other forge is routed back to it");
});

test("one forge failing doesn't stop the others being read", () => {
  const github = new FakeGitHub();
  github.set(snap(1));
  const broken = new Other();
  broken.poll = () => {
    throw new Error("git.home.lan: no answer");
  };
  const r = new ForgeRouter(
    () => [
      { host: "github.com", kind: "github", owner: "acme", name: "app", slug: "acme/app", entry: null },
      { host: "git.home.lan", kind: "forgejo", owner: "team", name: "svc", slug: "team/svc", entry: null },
    ],
    () => broken as unknown as Forge,
    github,
  );
  const p = r.poll({ repos: ["acme/app", "team/svc"], tracked: [] });
  assert.deepEqual(p.ours.map(prKey), ["acme/app#1"]);
  assert.match(p.errors?.join() ?? "", /no answer/);
});

test("a webhook counts only with the host's signature: Forgejo's and Gitea's, GitHub's, or GitLab's token", async () => {
  const { signed } = await import("../src/forge/hooks.ts");
  const { createHmac } = await import("node:crypto");
  const body = Buffer.from('{"action":"opened"}');
  const hex = createHmac("sha256", "s3cret").update(body).digest("hex");
  assert.equal(signed({ "x-forgejo-signature": hex }, body, "s3cret"), true);
  assert.equal(signed({ "x-gitea-signature": hex }, body, "s3cret"), true);
  assert.equal(signed({ "x-hub-signature-256": `sha256=${hex}` }, body, "s3cret"), true);
  assert.equal(signed({ "x-gitlab-token": "s3cret" }, body, "s3cret"), true);
  assert.equal(signed({ "x-forgejo-signature": hex }, Buffer.from('{"action":"closed"}'), "s3cret"), false, "another body");
  assert.equal(signed({ "x-forgejo-signature": hex }, body, "other"), false, "another secret");
  assert.equal(signed({}, body, "s3cret"), false, "unsigned");
});

test("one PR's state, in one light request: GitHub's and Forgejo's, merged, closed, open, or no such PR", () => {
  class Gh extends GhCli {
    queries: string[] = [];
    private readonly state: string | null;
    constructor(state: string | null) {
      super({ bin: "gh-not-run" });
      this.state = state;
    }
    // biome-ignore lint/suspicious/noExplicitAny: GitHub's JSON
    protected override graphql(query: string, vars: Record<string, string> = {}): any {
      this.queries.push(`${query} ${JSON.stringify(vars)}`);
      return { repository: { pullRequest: this.state ? { state: this.state } : null } };
    }
  }
  const merged = new Gh("MERGED");
  assert.equal(merged.prState({ owner: "acme", name: "app", number: 7 }), "MERGED");
  assert.match(merged.queries[0] ?? "", /pullRequest\(number: 7\) \{ state \}.*"o":"acme","n":"app"/);
  assert.equal(new Gh(null).prState({ owner: "acme", name: "app", number: 7 }), null);

  class Fj extends GiteaForge {
    // biome-ignore lint/suspicious/noExplicitAny: Forgejo's JSON
    private readonly pr: any;
    // biome-ignore lint/suspicious/noExplicitAny: Forgejo's JSON
    constructor(pr: any) {
      super({ host: "git.home.lan", token: "t", kind: "forgejo" });
      this.pr = pr;
    }
    override api(method: string, path: string, _b?: unknown, o: { ok404?: boolean } = {}) {
      assert.equal(`${method} ${path}`, "GET /repos/team/svc/pulls/3");
      assert.equal(o.ok404, true);
      return this.pr;
    }
  }
  const ref = { owner: "team", name: "svc", number: 3 };
  assert.equal(new Fj({ state: "closed", merged: true }).prState(ref), "MERGED");
  assert.equal(new Fj({ state: "closed", merged: false }).prState(ref), "CLOSED");
  assert.equal(new Fj({ state: "open", merged: false }).prState(ref), "OPEN");
  assert.equal(new Fj(null).prState(ref), null);
});

test("a merged PR's build on its base, in one light request: GitHub's and Forgejo's, or null when it isn't merged", () => {
  class Gh extends GhCli {
    // biome-ignore lint/suspicious/noExplicitAny: GitHub's JSON
    private readonly pr: any;
    // biome-ignore lint/suspicious/noExplicitAny: GitHub's JSON
    constructor(pr: any) {
      super({ bin: "gh-not-run" });
      this.pr = pr;
    }
    // biome-ignore lint/suspicious/noExplicitAny: GitHub's JSON
    protected override graphql(query: string): any {
      assert.match(query, /pullRequest\(number: 7\) \{ merged mergeCommit \{ oid statusCheckRollup/);
      return { repository: { pullRequest: this.pr } };
    }
  }
  const ref = { owner: "acme", name: "app", number: 7 };
  const contexts = [
    { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci/1" },
    { __typename: "StatusContext", context: "deploy", state: "PENDING", targetUrl: null },
  ];
  assert.deepEqual(
    new Gh({ merged: true, mergeCommit: { oid: "abc123", statusCheckRollup: { contexts: { nodes: contexts } } } }).mergeBuild(ref),
    {
      sha: "abc123",
      checks: [
        { name: "build", state: "fail", url: "https://ci/1" },
        { name: "deploy", state: "pending", url: null },
      ],
    },
  );
  assert.deepEqual(new Gh({ merged: true, mergeCommit: { oid: "abc123", statusCheckRollup: null } }).mergeBuild(ref), {
    sha: "abc123",
    checks: [],
  });
  assert.equal(new Gh({ merged: false, mergeCommit: null }).mergeBuild(ref), null);

  class Fj extends GiteaForge {
    // biome-ignore lint/suspicious/noExplicitAny: Forgejo's JSON
    private readonly pr: any;
    // biome-ignore lint/suspicious/noExplicitAny: Forgejo's JSON
    constructor(pr: any) {
      super({ host: "git.home.lan", token: "t", kind: "forgejo" });
      this.pr = pr;
    }
    override api(method: string, path: string) {
      if (path === "/repos/team/svc/pulls/3") return this.pr;
      const page = Number(/^GET \/repos\/team\/svc\/commits\/def456\/status\?limit=50&page=(\d)$/.exec(`${method} ${path}`)?.[1]);
      const ok = (i: number) => ({ context: `ci-${i}`, status: "success", target_url: "" });
      return { statuses: page === 1 ? Array.from({ length: 50 }, (_, i) => ok(i)) : [{ context: "late", status: "failure" }] };
    }
  }
  const fj = { owner: "team", name: "svc", number: 3 };
  const build = new Fj({ merged: true, merge_commit_sha: "def456" }).mergeBuild(fj);
  assert.equal(build?.sha, "def456");
  assert.equal(build?.checks.length, 51);
  assert.deepEqual(build?.checks[0], { name: "ci-0", state: "pass", url: null });
  assert.deepEqual(build?.checks[50], { name: "late", state: "fail", url: null }, "a status past the first page");
  assert.equal(new Fj({ merged: false, merge_commit_sha: null }).mergeBuild(fj), null);
});
