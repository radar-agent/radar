// GitHub, through the GitHub CLI's login (`gh auth login`), spending as little of the rate limit as possible.
//
// Eight agents each polling their own PR would run out of GitHub's hourly budget. So here:
//   - Each poll is ONE light GraphQL request: the viewer, the rate limit, both searches (your open PRs in Radar's
//     repos, and PRs where your review is requested) and the tracked PRs that left them (merged or closed), each
//     PR as a fingerprint (head commit, mergeability, review decision, overall check state, last update).
//   - Only PRs whose fingerprint moved get the full read (checks, review threads, reviews), batched into one more
//     request (a few, if many moved at once: one huge query makes GitHub time out). A quiet hour costs 60 small
//     requests, about 1% of the budget.
//   - Agents read the cached result (`radar pr show`), never GitHub, while they work.
//   - Only actions (reply, resolve, comment, review, rerun) are requests of their own, one each.

import { run } from "../../lib/run.ts";
import { nowMs } from "../../lib/time.ts";
import {
  type Check,
  type Forge,
  type ForgeCaps,
  ForgeError,
  fitToDiff,
  outOfDiff,
  type PollResult,
  type PrRef,
  type PrSnap,
  prKey,
  type RateLimit,
} from "../forge.ts";

export {
  type Check,
  fingerprint,
  type PollResult,
  type PrRef,
  type PrSnap,
  prKey,
  type RateLimit,
  type Review,
  type Thread,
  type ThreadComment,
} from "../forge.ts";

// The light fragment every poll reads, and the full one only PRs that changed get. Mergeability is neither: asking
// GitHub for it on every PR the searches return (the person's own PRs and review requests, ~100) took the poll past
// GitHub's ten-second limit, answered with a 502 or 504. It's read for the followed PRs alone (MERGE, in batches).
const LIGHT = `fragment L on PullRequest {
  id number url title state isDraft updatedAt author { login }
  headRefName headRefOid headRepositoryOwner { login } baseRefName reviewDecision
  repository { name owner { login } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login } } } }
}`;
const PR = `fragment PR on PullRequest {
  ...L
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 50) { pageInfo { hasNextPage } nodes {
    __typename ... on CheckRun { name conclusion status startedAt detailsUrl } ... on StatusContext { context state targetUrl } } } } } } }
  reviewThreads(first: 50) { nodes { id isResolved isOutdated path line comments(last: 6) { nodes { id author { __typename login } authorAssociation body url createdAt } } } }
  reviews(last: 10) { nodes { id author { __typename login } authorAssociation state body submittedAt commit { oid } } }
}
${LIGHT}`;

const str = (s: string) => JSON.stringify(s);

const alias = (prs: PrRef[], frag: string) =>
  prs
    .map((t, i) => `t${i}: repository(owner: ${str(t.owner)}, name: ${str(t.name)}) { pullRequest(number: ${t.number}) { ...${frag} } }`)
    .join("\n  ");

// Every read is paged or batched, because GitHub's gateway gives up on a query after ten seconds (a 502 or 504) and
// the whole poll failed with it. The poll used to be one query: both searches and every PR Radar follows (60 and more),
// each with its checks' overall state. Now the searches page by cursor, the followed PRs the searches didn't return
// go in batches, and a batch the gateway drops is read again in halves (`inBatches`).
export const SEARCH_PAGE = 25;
/** The most pages a search reads in one poll (SEARCH_PAGE × this PRs). */
export const SEARCH_PAGES = 8;
export const TRACK_BATCH = 20;
export const MERGE_BATCH = 10;
export const DETAIL_BATCH = 4;
/** The smallest page a search shrinks to when the gateway drops one. */
const MIN_PAGE = 5;

export type SearchPage = { alias: "ours" | "asked"; query: string; after: string | null };

/** The searches' next pages, in one query: the viewer the first time, and the rate limit every time. */
export function searchQuery(q: { pages: SearchPage[]; first: number; viewer: boolean }): string {
  const page = (p: SearchPage) =>
    `${p.alias}: search(query: ${str(p.query)}, type: ISSUE, first: ${q.first}${p.after ? `, after: ${str(p.after)}` : ""}) { pageInfo { hasNextPage endCursor } nodes { ...L } }`;
  return `query {
  ${q.viewer ? "viewer { login }\n  " : ""}rateLimit { remaining limit resetAt cost }
  ${q.pages.map(page).join("\n  ")}
}
${LIGHT}`;
}

/** The light read of PRs Radar follows that the searches didn't return (closed, merged, or not the person's). */
export const trackedQuery = (prs: PrRef[]) => `query {\n  ${alias(prs, "L")}\n}\n${LIGHT}`;

/** Mergeability for a few PRs. */
export const mergeQuery = (prs: PrRef[]) => `query {\n  ${alias(prs, "M")}\n}\nfragment M on PullRequest { mergeable mergeStateStatus }`;

/** Full reads for the PRs that changed, in one query. */
export const detailQuery = (prs: PrRef[]) => `query {\n  ${alias(prs, "PR")}\n}\n${PR}`;

/** GitHub didn't answer in time: its gateway's 502 or 504, a body cut off, or its own "timeout" error. Asking for less
 *  is what helps. */
const GATEWAY = /HTTP 50[234]|unexpected end of JSON|result of a timeout|timed out/i;
export const isGateway = (e: unknown) => e instanceof GitHubError && GATEWAY.test(e.message);

/** `read` over `items` in batches of `size`; a batch the gateway drops is read again as two halves, down to one item.
 *  Any other error, or a single item that still times out, is thrown. */
export function inBatches<T, R>(items: T[], size: number, read: (chunk: T[]) => R[]): R[] {
  const out: R[] = [];
  const go = (chunk: T[]) => {
    try {
      out.push(...read(chunk));
    } catch (e) {
      if (chunk.length < 2 || !isGateway(e)) throw e;
      const mid = Math.ceil(chunk.length / 2);
      go(chunk.slice(0, mid));
      go(chunk.slice(mid));
    }
  };
  for (let i = 0; i < items.length; i += size) go(items.slice(i, i + size));
  return out;
}

// biome-ignore lint/suspicious/noExplicitAny: GitHub's GraphQL JSON, read loosely field by field
type Node = Record<string, any>;

const checkState = (n: Node): Check["state"] => {
  if (n.__typename === "StatusContext")
    return n.state === "SUCCESS" ? "pass" : n.state === "PENDING" || n.state === "EXPECTED" ? "pending" : "fail";
  // A cancelled run is no result (checksOf): pending, never a failure that queues a round nor a pass.
  if (n.status !== "COMPLETED" || n.conclusion === "CANCELLED") return "pending";
  return ["SUCCESS", "NEUTRAL"].includes(n.conclusion) ? "pass" : n.conclusion === "SKIPPED" ? "skipped" : "fail";
};

const cancelled = (n: Node) => n.__typename === "CheckRun" && n.conclusion === "CANCELLED";
const started = (n: Node): number => {
  try {
    return n.startedAt ? Temporal.Instant.from(n.startedAt).epochMilliseconds : 0;
  } catch {
    return 0;
  }
};

/** The head commit's checks. GitHub cancels a run when a newer run of the same check replaces it (a workflow's
 *  concurrency group; a push and a pull_request event on one commit), and reported every one as failed, so each
 *  queued a round to fix nothing. A cancelled run is dropped when the head has a newer run of that check; when it's
 *  the only one, the check is pending: a required check someone cancelled by hand never makes a PR look green. */
export function checksOf(contexts: Node[]): Check[] {
  const name = (n: Node): string => n.name ?? n.context;
  return contexts
    .filter((n) => !cancelled(n) || !contexts.some((o) => o !== n && name(o) === name(n) && started(o) > started(n)))
    .map((n) => ({ name: name(n), state: checkState(n), url: n.detailsUrl ?? n.targetUrl ?? null }));
}

/** Whether a comment's author has standing in the repo: its owner, a member or collaborator, or an app installed on it. */
export const trustedAuthor = (c: Node) =>
  c.author?.__typename === "Bot" || ["OWNER", "MEMBER", "COLLABORATOR"].includes(c.authorAssociation);

export function toSnap(n: Node): PrSnap & { rollup: string | null; moreChecks: boolean } {
  const rollup = n.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  const contexts: Node[] = rollup?.contexts?.nodes ?? [];
  return {
    rollup: rollup?.state ?? null,
    moreChecks: rollup?.contexts?.pageInfo?.hasNextPage === true,
    owner: n.repository.owner.login,
    name: n.repository.name,
    number: n.number,
    id: n.id,
    url: n.url,
    title: n.title,
    author: n.author?.login ?? "",
    state: n.state,
    isDraft: n.isDraft,
    headRef: n.headRefName,
    headSha: n.headRefOid,
    headOwner: n.headRepositoryOwner?.login ?? null,
    baseRef: n.baseRefName,
    mergeable: n.mergeable,
    mergeState: n.mergeStateStatus,
    reviewDecision: n.reviewDecision ?? null,
    updatedAt: n.updatedAt,
    checks: checksOf(contexts),
    threads: (n.reviewThreads?.nodes ?? []).map((t: Node) => ({
      id: t.id,
      path: t.path ?? null,
      line: t.line ?? null,
      isResolved: t.isResolved,
      isOutdated: t.isOutdated,
      comments: (t.comments?.nodes ?? []).map((c: Node) => ({
        id: c.id,
        author: c.author?.login ?? "",
        body: c.body,
        url: c.url,
        at: c.createdAt,
        trusted: trustedAuthor(c),
      })),
    })),
    reviews: (n.reviews?.nodes ?? []).map((r: Node) => ({
      id: r.id,
      author: r.author?.login ?? "",
      state: r.state,
      body: r.body ?? "",
      at: r.submittedAt,
      commit: r.commit?.oid ?? null,
      trusted: trustedAuthor(r),
    })),
    reviewRequested: (n.reviewRequests?.nodes ?? []).map((r: Node) => r.requestedReviewer?.login).filter(Boolean),
  };
}

export class GitHubError extends ForgeError {
  override name = "GitHubError";
}

export const GITHUB_CAPS: ForgeCaps = {
  replyInThread: true,
  resolveThread: "native",
  rerunFailed: true,
  draft: "native",
  reviewRequests: true,
};

/** `env` for a gh command whose output Radar reads: gh colours its JSON when forced to (CLICOLOR_FORCE, GH_FORCE_TTY,
 *  which some terminals and agent harnesses export), and coloured JSON doesn't parse. NO_COLOR alone isn't enough:
 *  CLICOLOR_FORCE=1 overrides it. */
export function plainGh(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, NO_COLOR: "1", CLICOLOR_FORCE: "0" };
  delete out.GH_FORCE_TTY;
  return out;
}

/** GitHub through `gh api graphql`, with gh's own login: the default account for the host, or `user`'s (one of the
 *  accounts `gh auth login` added), whose token goes into that one command's environment and nowhere else. A host
 *  other than github.com is a GitHub Enterprise server gh is logged in to. */
export class GhCli implements Forge {
  readonly kind = "github" as const;
  readonly host: string;
  readonly caps = GITHUB_CAPS;
  private readonly bin: string;
  private readonly user: string | null;
  private token: { value: string; at: number } | null = null;
  constructor(o: { host?: string; user?: string | null; bin?: string } | string = {}) {
    const opts = typeof o === "string" ? { bin: o } : o;
    this.bin = opts.bin ?? "gh";
    this.host = opts.host ?? "github.com";
    this.user = opts.user ?? null;
  }

  /** The environment each gh command gets: plain output, its host, and the chosen account's token (refreshed by gh as
   *  needed). */
  private env(): NodeJS.ProcessEnv {
    const env = plainGh();
    if (this.host === "github.com" && !this.user) return env;
    env.GH_HOST = this.host;
    if (this.user) {
      if (!this.token || nowMs() - this.token.at > 5 * 60_000) {
        const t = run(this.bin, ["auth", "token", "-u", this.user, "-h", this.host], { timeoutMs: 15_000, input: "" });
        if (!t.ok || !t.stdout.trim())
          throw new GitHubError(`gh has no login for ${this.user} on ${this.host}: gh auth login -h ${this.host}, then try again`);
        this.token = { value: t.stdout.trim(), at: nowMs() };
      }
      env[this.host === "github.com" ? "GH_TOKEN" : "GH_ENTERPRISE_TOKEN"] = this.token.value;
    }
    return env;
  }

  /** One GraphQL request through gh. Protected so a test can stand in for GitHub (test/github-paging.test.ts). */
  protected graphql(query: string, vars: Record<string, string> = {}): Node {
    const args = ["api", "graphql", "-f", `query=${query}`, ...Object.entries(vars).flatMap(([k, v]) => ["-f", `${k}=${v}`])];
    const env = this.env();
    let r = run(this.bin, args, { timeoutMs: 60_000, env });
    // GitHub's gateway sometimes drops a request (a 502 or 504, or a cut-off body gh can't parse). A read is safe to
    // ask again once; a mutation isn't (it may have happened).
    if (!r.ok && query.trimStart().startsWith("query") && /HTTP 50[234]|unexpected end of JSON/i.test(r.stderr))
      r = run(this.bin, args, { timeoutMs: 60_000, env });
    let body: Node = {};
    try {
      body = JSON.parse(r.stdout || "{}");
    } catch {}
    if (!r.ok || body.errors?.length) {
      const why = body.errors?.map((e: Node) => e.message).join("; ") || r.stderr.trim() || "no response";
      throw new GitHubError(/rate limit/i.test(why) ? `GitHub's rate limit is used up: ${why}` : `GitHub: ${why}`);
    }
    // gh said it worked but printed nothing Radar can read: say so, rather than fail later on a missing field.
    if (!body.data) throw new GitHubError(`GitHub: gh printed no data Radar could read: ${JSON.stringify(r.stdout.slice(0, 120))}`);
    return body.data;
  }

  poll(q: { repos: string[]; tracked: PrRef[] }): PollResult {
    if (!q.repos.length && !q.tracked.length) throw new GitHubError("no GitHub repos to follow");
    const scope = q.repos.map((r) => `repo:${r}`).join(" ");
    const found = { ours: [] as PrSnap[], asked: [] as PrSnap[] };
    let pages: SearchPage[] = [
      { alias: "ours", query: `is:pr is:open author:@me archived:false ${scope}`, after: null },
      { alias: "asked", query: `is:pr is:open user-review-requested:@me archived:false ${scope}`, after: null },
    ];
    let viewer: string | null = null;
    let rate: RateLimit | null = null;
    let first = SEARCH_PAGE;
    for (let read = 0; pages.length && read < SEARCH_PAGES; ) {
      let d: Node;
      try {
        d = this.graphql(searchQuery({ pages, first, viewer: !viewer }));
      } catch (e) {
        if (first <= MIN_PAGE || !isGateway(e)) throw e;
        first = Math.max(MIN_PAGE, Math.ceil(first / 2));
        continue;
      }
      viewer ??= d.viewer.login as string;
      rate = d.rateLimit;
      read++;
      const next: SearchPage[] = [];
      for (const p of pages) {
        const s = d[p.alias];
        found[p.alias].push(...(s?.nodes ?? []).filter((n: Node) => n?.id).map(toSnap));
        if (s?.pageInfo?.hasNextPage && s.pageInfo.endCursor) next.push({ ...p, after: s.pageInfo.endCursor });
      }
      pages = next;
    }
    // A followed PR the searches returned is already read; only the rest are asked for.
    const searched = new Map([...found.ours, ...found.asked].map((p) => [prKey(p), p]));
    const tracked = new Map<string, PrSnap>();
    const rest = q.tracked.filter((t) => {
      const p = searched.get(prKey(t));
      if (p) tracked.set(prKey(t), p);
      return !p;
    });
    for (const p of inBatches(rest, TRACK_BATCH, (chunk) => this.aliased(trackedQuery(chunk), chunk.length).map(toSnap)))
      tracked.set(prKey(p), p);
    return { viewer: viewer as string, rate: rate as RateLimit, ours: found.ours, reviewRequests: found.asked, tracked };
  }

  /** The `t0…tN` answers of an aliased query, the ones GitHub found. */
  private aliased(query: string, n: number): Node[] {
    const d = this.graphql(query);
    return Array.from({ length: n }, (_, i) => d[`t${i}`]?.pullRequest).filter((x): x is Node => !!x);
  }

  mergeability(prs: PrRef[]): Map<string, { mergeable: string; mergeState: string }> {
    const read = inBatches(prs, MERGE_BATCH, (chunk) => {
      const d = this.graphql(mergeQuery(chunk));
      return chunk.flatMap((r, j) => {
        const n = d[`t${j}`]?.pullRequest;
        return n ? [[prKey(r), { mergeable: n.mergeable as string, mergeState: n.mergeStateStatus as string }] as const] : [];
      });
    });
    return new Map(read);
  }

  details(prs: PrRef[]): PrSnap[] {
    return inBatches(prs, DETAIL_BATCH, (chunk) => this.aliased(detailQuery(chunk), chunk.length).map(toSnap));
  }

  reply(threadId: string, body: string) {
    this.graphql(
      "mutation($t: ID!, $b: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $t, body: $b}) { comment { id } } }",
      { t: threadId, b: body },
    );
  }
  resolve(threadId: string) {
    this.graphql("mutation($t: ID!) { resolveReviewThread(input: {threadId: $t}) { thread { id } } }", { t: threadId });
  }
  comment(prId: string, body: string) {
    this.graphql("mutation($s: ID!, $b: String!) { addComment(input: {subjectId: $s, body: $b}) { commentEdge { node { id } } } }", {
      s: prId,
      b: body,
    });
  }
  review(
    prId: string,
    review: { event: "COMMENT" | "REQUEST_CHANGES" | "APPROVE"; body: string; comments: { path: string; line: number; body: string }[] },
  ): string {
    // GitHub refuses the whole review ("Line could not be resolved") if one inline comment is on a line outside the
    // PR's diff, so those go into the body. Without the diff (too large for GitHub to send), try them all inline, and
    // if GitHub refuses, all in the body: a refused review was never created, so sending it again is safe.
    const diff = review.comments.length ? this.prDiff(prId) : null;
    const r = diff === null ? review : fitToDiff(review, diff);
    const post = (x: typeof r) => {
      // The inline comments go as a JSON variable (gh's -F would split them); build the literal safely instead.
      const threads = x.comments.map((c) => `{path: ${str(c.path)}, line: ${c.line}, body: ${str(c.body)}}`).join(", ");
      const d = this.graphql(
        `mutation($p: ID!, $b: String!) { addPullRequestReview(input: {pullRequestId: $p, event: ${x.event}, body: $b, threads: [${threads}]}) { pullRequestReview { url } } }`,
        { p: prId, b: x.body },
      );
      return d.addPullRequestReview.pullRequestReview.url as string;
    };
    try {
      return post(r);
    } catch (e) {
      if (!r.comments.length || !/could not be resolved/i.test((e as Error).message)) throw e;
      return post(outOfDiff(r, r.comments));
    }
  }
  /** A PR's diff as it stands, or null when GitHub won't send it (too large) or it can't be read. */
  private prDiff(prId: string): string | null {
    try {
      const pr = this.graphql("query($p: ID!) { node(id: $p) { ... on PullRequest { number repository { nameWithOwner } } } }", {
        p: prId,
      })?.node;
      if (!pr?.number) return null;
      const env = this.env();
      const r = run(
        this.bin,
        ["api", "-H", "Accept: application/vnd.github.diff", `repos/${pr.repository.nameWithOwner}/pulls/${pr.number}`],
        { timeoutMs: 60_000, env },
      );
      return r.ok ? r.stdout : null;
    } catch {
      return null;
    }
  }
  repoForPr(owner: string, name: string, head: string) {
    const d = this.graphql(
      "query($o: String!, $n: String!, $h: String!) { repository(owner: $o, name: $n) { id defaultBranchRef { name } pullRequests(headRefName: $h, states: OPEN, first: 1) { nodes { number url } } } }",
      { o: owner, n: name, h: head },
    );
    const r = d.repository;
    if (!r) throw new GitHubError(`no repository ${owner}/${name} (or this login can't see it)`);
    return {
      id: r.id as string,
      defaultBranch: (r.defaultBranchRef?.name as string) ?? "main",
      open: (r.pullRequests?.nodes?.[0] as { number: number; url: string } | undefined) ?? null,
    };
  }
  openPr(o: { repositoryId: string; base: string; head: string; title: string; body: string; draft: boolean }) {
    const d = this.graphql(
      `mutation($r: ID!, $b: String!, $h: String!, $t: String!, $body: String!) { createPullRequest(input: {repositoryId: $r, baseRefName: $b, headRefName: $h, title: $t, body: $body, draft: ${o.draft}}) { pullRequest { id number url } } }`,
      { r: o.repositoryId, b: o.base, h: o.head, t: o.title, body: o.body },
    );
    return d.createPullRequest.pullRequest as { id: string; number: number; url: string };
  }
  closePr(prId: string) {
    this.graphql("mutation($p: ID!) { closePullRequest(input: {pullRequestId: $p}) { pullRequest { id } } }", { p: prId });
  }
  readyPr(prId: string) {
    this.graphql("mutation($p: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $p}) { pullRequest { id } } }", { p: prId });
  }
  editPr(prId: string, o: { title?: string; body?: string }) {
    const vars: Record<string, string> = { p: prId };
    const fields: string[] = [];
    if (o.title !== undefined) {
      vars.t = o.title;
      fields.push("title: $t");
    }
    if (o.body !== undefined) {
      vars.b = o.body;
      fields.push("body: $b");
    }
    if (!fields.length) return;
    const decl = ["$p: ID!", ...(o.title !== undefined ? ["$t: String!"] : []), ...(o.body !== undefined ? ["$b: String!"] : [])].join(
      ", ",
    );
    this.graphql(`mutation(${decl}) { updatePullRequest(input: {pullRequestId: $p, ${fields.join(", ")}}) { pullRequest { id } } }`, vars);
  }
  /** The GitHub Actions runs behind the failing checks (their URLs name them), each re-run for its failed jobs. */
  rerunFailed(pr: PrRef, failed: Check[]): string[] {
    const runs = [...new Set(failed.map((x) => /\/actions\/runs\/(\d+)/.exec(x.url ?? "")?.[1]).filter((x): x is string => !!x))];
    const env = this.env();
    for (const id of runs) {
      const r = run(
        this.bin,
        ["run", "rerun", id, "--failed", "-R", `${this.host === "github.com" ? "" : `${this.host}/`}${pr.owner}/${pr.name}`],
        { timeoutMs: 60_000, env },
      );
      if (!r.ok) throw new GitHubError(`rerun ${id}: ${r.stderr.trim()}`);
    }
    return runs;
  }
  label(pr: PrRef, o: { add: string[]; remove: string[] }): void {
    const env = this.env();
    const args = [...o.add.flatMap((l) => ["--add-label", l]), ...o.remove.flatMap((l) => ["--remove-label", l])];
    const r = run(
      this.bin,
      ["pr", "edit", String(pr.number), "-R", `${this.host === "github.com" ? "" : `${this.host}/`}${pr.owner}/${pr.name}`, ...args],
      { timeoutMs: 60_000, env },
    );
    if (!r.ok) throw new GitHubError(`label #${pr.number}: ${r.stderr.trim()}`);
  }
}
