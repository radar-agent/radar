// GitHub, through the GitHub CLI's login (`gh auth login`), spending as little of the rate limit as possible:
//   - A poll is a light read: the viewer, the rate limit, both searches (your open PRs in Radar's repos, and PRs
//     asking for your review) and the followed PRs they didn't return, each PR as a fingerprint.
//   - Only PRs whose fingerprint moved get the full read (checks, review threads, reviews), in small batches.
//   - Agents read the cached result (`radar pr show`), never GitHub.
//   - Each action (reply, resolve, comment, review, rerun) is one request.

import { run } from "../../lib/run.ts";
import { nowMs } from "../../lib/time.ts";
import {
  type Check,
  type Forge,
  type ForgeCaps,
  ForgeError,
  fitToDiff,
  type MergeBuild,
  type OthersPr,
  outOfDiff,
  type PollResult,
  type PrRef,
  type PrSnap,
  prKey,
  type QueueRemoval,
  type RateLimit,
  StillRunning,
} from "../forge.ts";
import { MEDIA_BRANCH, MEDIA_COMMIT } from "../media.ts";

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

// The light fragment every poll reads, and the full one only PRs that changed get. The light one counts checks by state
// and open threads, because neither a check finishing nor a thread being resolved has to move the PR's overall state or
// its updatedAt. Mergeability is in neither: it is slow for GitHub to compute, so it's read for the followed PRs alone
// (`mergeQuery`, in batches).
const LIGHT = `fragment L on PullRequest {
  id number url title state isDraft updatedAt author { login }
  headRefName headRefOid headRepositoryOwner { login } baseRefName reviewDecision
  repository { name owner { login } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state
    counts: contexts(first: 1) { checkRunCountsByState { state count } statusContextCountsByState { state count } } } } } }
  openThreads: reviewThreads(first: 100) { nodes { isResolved isOutdated } }
  reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login } } } }
}`;
const CHECK =
  "__typename ... on CheckRun { name conclusion status startedAt detailsUrl } ... on StatusContext { context state targetUrl createdAt }";
const PR = `fragment PR on PullRequest {
  ...L
  changedFiles body
  labels(first: 30) { nodes { name } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage endCursor } nodes {
    ${CHECK} } } } } } }
  reviewThreads(first: 100) { nodes { id isResolved isOutdated path line comments(last: 6) { nodes { id author { __typename login } authorAssociation body url createdAt } } } }
  reviews(last: 10) { nodes { id author { __typename login } authorAssociation state body submittedAt commit { oid } } }
}
${LIGHT}`;

const str = (s: string) => JSON.stringify(s);

const alias = (prs: PrRef[], frag: string) =>
  prs
    .map((t, i) => `t${i}: repository(owner: ${str(t.owner)}, name: ${str(t.name)}) { pullRequest(number: ${t.number}) { ...${frag} } }`)
    .join("\n  ");

// Every read is paged or batched, because GitHub's gateway gives up on a query after ten seconds (a 502 or 504). A
// batch the gateway drops is read again in halves (`inBatches`).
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

/** A page of other people's open PRs, newest first, with who is asked to review each and who has. A requested reviewer
 *  with no login here is a team or an app. */
export const othersQuery = (q: { repos: string[]; since?: string; first: number; after: string | null }) => {
  const search = `is:pr is:open draft:false -author:@me archived:false sort:created-desc${q.since ? ` created:>=${q.since}` : ""} ${q.repos.map((r) => `repo:${r}`).join(" ")}`;
  return `query {
  viewer { login }
  search(query: ${str(search)}, type: ISSUE, first: ${q.first}${q.after ? `, after: ${str(q.after)}` : ""}) { pageInfo { hasNextPage endCursor } nodes { ... on PullRequest {
    number url title isDraft createdAt author { __typename login } authorAssociation headRepositoryOwner { login }
    repository { name owner { login } }
    reviewRequests(first: 50) { nodes { requestedReviewer { ... on User { login } } } }
    latestReviews(first: 50) { nodes { author { __typename login } } }
  } } }
}`;
};

/** The light read of PRs Radar follows that the searches didn't return (closed, merged, or not the person's). */
export const trackedQuery = (prs: PrRef[]) => `query {\n  ${alias(prs, "L")}\n}\n${LIGHT}`;

/** Mergeability, and whether each PR is in its base's merge queue (`queue`: off for a GitHub Enterprise server too old
 *  to have the field). */
export const mergeQuery = (prs: PrRef[], queue = true) =>
  `query {\n  ${alias(prs, "M")}\n}\nfragment M on PullRequest { mergeable mergeStateStatus${queue ? " isInMergeQueue" : ""} }`;
/** A server without merge queues refuses their fields and events by name. */
const NO_QUEUE_FIELD = /MergeQueue|MERGE_QUEUE/;

/** The merge queue's latest event on a PR (in or out), and when its head was committed: whether a removal still stands
 *  on the head it has now. */
const QUEUE_EVENTS = `queueEvents: timelineItems(last: 1, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT]) { nodes {
    __typename ... on AddedToMergeQueueEvent { createdAt } ... on RemovedFromMergeQueueEvent { createdAt reason } } }
  commits(last: 1) { nodes { commit { committedDate } } }`;

/** The full read. Whether a check is required depends on the PR it's asked about, so each PR asks with its own number.
 *  `queue`: off for a server without merge queues. */
export const detailQuery = (prs: PrRef[], queue = true) => {
  const required = (n: number) =>
    `commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes { ... on CheckRun { isRequired(pullRequestNumber: ${n}) } ... on StatusContext { isRequired(pullRequestNumber: ${n}) } } } } } } }`;
  const pr = (t: PrRef, i: number) =>
    `t${i}: repository(owner: ${str(t.owner)}, name: ${str(t.name)}) { pullRequest(number: ${t.number}) { ...PR ${required(t.number)}${queue ? ` ${QUEUE_EVENTS}` : ""} } }`;
  return `query {\n  ${prs.map(pr).join("\n  ")}\n}\n${PR}`;
};

/** The most pages of 100 checks a full read goes through. */
export const CHECK_PAGES = 10;
/** One more page of the checks on a PR's head, after the full read's 100. */
export const checksQuery = (pr: PrRef, after: string) => {
  const n = Math.trunc(pr.number);
  return `query { repository(owner: ${str(pr.owner)}, name: ${str(pr.name)}) { pullRequest(number: ${n}) { headRefOid
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100, after: ${str(after)}) { pageInfo { hasNextPage endCursor } nodes {
    ${CHECK} ... on CheckRun { isRequired(pullRequestNumber: ${n}) } ... on StatusContext { isRequired(pullRequestNumber: ${n}) } } } } } } } } } }`;
};

/** GitHub's reason for taking a PR out of its merge queue, in Radar's words. */
export function queueReason(reason: unknown): QueueRemoval["reason"] {
  const r = String(reason ?? "").toLowerCase();
  if (/conflict/.test(r)) return "merge_conflict";
  return /fail|check|ci_|timeout|timed_out/.test(r) ? "failed_checks" : "other";
}

/** The full read's merge queue removal, when the queue's latest event on the PR took it out and the head wasn't
 *  committed after that (a later head is new work the queue hasn't seen). Its merge group's checks come apart. */
export function removalOf(n: Node): Omit<QueueRemoval, "checks"> | null {
  const e = n.queueEvents?.nodes?.at(-1);
  if (e?.__typename !== "RemovedFromMergeQueueEvent" || !e.createdAt || !n.headRefOid) return null;
  const committed = n.commits?.nodes?.[0]?.commit?.committedDate;
  if (committed && at(committed) > at(e.createdAt)) return null;
  return { at: e.createdAt, reason: queueReason(e.reason), head: n.headRefOid };
}

/** A merge group's check runs, as the REST API lists them, as Checks: each failure with what its output says. */
export function groupChecksOf(runs: Node[]): Check[] {
  const said = new Map<string, string>();
  for (const r of runs) {
    const s = [r.output?.title, r.output?.summary].filter((x) => typeof x === "string" && x.trim()).join(": ");
    if (s && r.name) said.set(r.name, s);
  }
  const nodes = runs.map((r) => ({
    __typename: "CheckRun",
    name: r.name,
    status: String(r.status ?? "").toUpperCase(),
    conclusion: r.conclusion ? String(r.conclusion).toUpperCase() : null,
    startedAt: r.started_at ?? null,
    detailsUrl: r.html_url ?? r.details_url ?? null,
  }));
  return checksOf(nodes).map((c) => (c.state === "fail" && said.has(c.name) ? { ...c, summary: said.get(c.name) } : c));
}

/** GitHub didn't answer in time: its gateway's 502 or 504, a body cut off, or its own "timeout" error. Asking for less
 *  helps. */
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
  // A cancelled run is no result (checksOf): pending, neither a failure nor a pass.
  if (n.status !== "COMPLETED" || n.conclusion === "CANCELLED") return "pending";
  return ["SUCCESS", "NEUTRAL"].includes(n.conclusion) ? "pass" : n.conclusion === "SKIPPED" ? "skipped" : "fail";
};

/** A GitHub timestamp in epoch ms (0 when it has none). */
const at = (s: unknown): number => {
  try {
    return Temporal.Instant.from(String(s)).epochMilliseconds;
  } catch {
    return 0;
  }
};

/** When a run (or a status) started: a run still queued, with no start yet, is the newest of its check. */
const started = (n: Node): number => {
  const at = n.startedAt ?? n.createdAt;
  if (!at) return n.__typename === "CheckRun" && n.status !== "COMPLETED" ? Number.POSITIVE_INFINITY : 0;
  try {
    return Temporal.Instant.from(at).epochMilliseconds;
  } catch {
    return 0;
  }
};

/** The head commit's checks, one per name: the newest run of each decides. A check runs more than once on one commit
 *  (a re-run, a push and a pull_request event, a concurrency group cancelling the older run), and only the latest says
 *  where it stands, so a failure a later run passed isn't a failure. A cancelled run is pending (checkState), so a
 *  check whose only or newest run was cancelled never makes a PR green. On a tie the later-listed run wins. */
export function checksOf(contexts: Node[]): Check[] {
  const name = (n: Node): string => n.name ?? n.context;
  const newest = new Map<string, Node>();
  for (const n of contexts) {
    const had = newest.get(name(n));
    if (!had || started(n) >= started(had)) newest.set(name(n), n);
  }
  return [...newest.values()].map((n) => {
    const state = checkState(n);
    const infra = state === "fail" ? infraOf(n) : null;
    return {
      name: name(n),
      state,
      url: n.detailsUrl ?? n.targetUrl ?? null,
      ...(typeof n.isRequired === "boolean" ? { required: n.isRequired } : {}),
      ...(infra ? { infra } : {}),
    };
  });
}

/** Steps of an Actions job that check the code out or set the runner up: a failure there (a clone that exits 128, a
 *  toolchain download that times out) is the runner's, not the code's. */
const SETUP_STEP = /^(set up job|initialize containers|run actions\/checkout|checkout|run actions\/setup-|set up )/i;

/** Why a failed check run is the runner's, from what GitHub says of it: it never started, or its first failed step
 *  checks the code out or sets the runner up. Null for any other failure, and when the read has no steps. */
function infraOf(n: Node): string | null {
  if (n.__typename !== "CheckRun") return null;
  if (n.conclusion === "STARTUP_FAILURE") return "the run never started (a startup failure)";
  const failed = (n.steps?.nodes ?? []).find((s: Node) => s?.conclusion === "FAILURE");
  return failed && SETUP_STEP.test(String(failed.name ?? "")) ? `it failed at "${failed.name}", before any of the code ran` : null;
}

/** How many checks are in each state, and how many threads are open, as one string: what the fingerprint compares. */
function countsOf(n: Node): string {
  const c = n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.counts;
  const checks = [...(c?.checkRunCountsByState ?? []), ...(c?.statusContextCountsByState ?? [])]
    .filter((x: Node) => x.count)
    .map((x: Node) => `${x.state}:${x.count}`);
  const open = (n.openThreads?.nodes ?? []).filter((t: Node) => !t.isResolved && !t.isOutdated).length;
  return [...checks, `threads:${open}`].join(",");
}

/** One of `othersQuery`'s PRs, as Radar reads it. */
export function toOthersPr(n: Node, viewer: string): OthersPr {
  const who = (a: Node | null | undefined) => ({ login: (a?.login as string | undefined) ?? "", bot: a?.__typename === "Bot" });
  const author = who(n.author);
  const on = [
    ...(n.reviewRequests?.nodes ?? []).map((r: Node) => who(r.requestedReviewer)),
    ...(n.latestReviews?.nodes ?? []).map((r: Node) => who(r.author)),
  ].filter((r) => r.login && r.login !== author.login);
  return {
    owner: n.repository.owner.login,
    name: n.repository.name,
    number: n.number,
    url: n.url,
    title: n.title,
    author,
    trusted: trustedAuthor(n) || n.headRepositoryOwner?.login === n.repository.owner.login,
    isDraft: n.isDraft,
    createdAt: n.createdAt,
    viewer,
    reviewers: [...new Map(on.map((r) => [r.login, r])).values()],
  };
}

/** Whether a comment's author has standing in the repo: its owner, a member or collaborator, or an app installed on it. */
export const trustedAuthor = (c: Node) =>
  c.author?.__typename === "Bot" || ["OWNER", "MEMBER", "COLLABORATOR"].includes(c.authorAssociation);

export function toSnap(n: Node): PrSnap & { rollup: string | null; moreChecks: boolean; counts: string } {
  const rollup = n.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  const contexts: Node[] = rollup?.contexts?.nodes ?? [];
  return {
    rollup: rollup?.state ?? null,
    counts: countsOf(n),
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
    ...(typeof n.changedFiles === "number" ? { changedFiles: n.changedFiles } : {}),
    ...(typeof n.body === "string" ? { body: n.body } : {}),
    ...(n.labels?.nodes ? { labels: (n.labels.nodes as Node[]).map((l) => String(l.name)) } : {}),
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

/** `env` for a gh command whose output Radar reads: gh colours its JSON when CLICOLOR_FORCE or GH_FORCE_TTY is set,
 *  and coloured JSON doesn't parse. NO_COLOR alone isn't enough: CLICOLOR_FORCE=1 overrides it. */
export function plainGh(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, NO_COLOR: "1", CLICOLOR_FORCE: "0" };
  delete out.GH_FORCE_TTY;
  return out;
}

/** GitHub through `gh api graphql`, with gh's own login: the host's default account, or `user`'s, whose token goes
 *  into each command's environment and nowhere else. A host other than github.com is a GitHub Enterprise server. */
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

  /** The environment each gh command gets: plain output, its host, and the chosen account's token. */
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

  /** One GraphQL request through gh. Protected so a test can stand in for GitHub. */
  protected graphql(query: string, vars: Record<string, string> = {}): Node {
    const args = ["api", "graphql", "-f", `query=${query}`, ...Object.entries(vars).flatMap(([k, v]) => ["-f", `${k}=${v}`])];
    const env = this.env();
    let r = run(this.bin, args, { timeoutMs: 60_000, env });
    // GitHub's gateway sometimes drops a request. A read is safe to retry once; a mutation isn't (it may have happened).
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
    if (!body.data) throw new GitHubError(`GitHub: gh printed no data Radar could read: ${JSON.stringify(r.stdout.slice(0, 120))}`);
    return body.data;
  }

  /** One REST request through gh, its body as JSON on stdin. `ok404`: a 404 is null, not an error. Protected so a test
   *  can stand in for GitHub. */
  protected rest(method: string, path: string, body?: unknown, o: { ok404?: boolean } = {}): Node | null {
    const args = ["api", "-X", method, path, ...(body === undefined ? [] : ["--input", "-"])];
    const r = run(this.bin, args, { timeoutMs: 300_000, env: this.env(), input: body === undefined ? "" : JSON.stringify(body) });
    if (!r.ok && o.ok404 && /HTTP 404/.test(r.stderr)) return null;
    if (!r.ok) throw new GitHubError(`GitHub ${method} ${path}: ${r.stderr.trim() || "no response"}`);
    try {
      return JSON.parse(r.stdout || "{}");
    } catch {
      throw new GitHubError(`GitHub ${method} ${path}: gh printed no JSON Radar could read`);
    }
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
    // Followed PRs the searches already returned aren't read again.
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

  /** Whether this server knows merge queues: until a query is refused for the field, it's asked. */
  private queues = true;
  mergeability(prs: PrRef[]): Map<string, { mergeable: string; mergeState: string; queued?: boolean }> {
    const ask = (chunk: PrRef[]): Node => {
      try {
        return this.graphql(mergeQuery(chunk, this.queues));
      } catch (e) {
        if (!this.queues || !(e instanceof GitHubError) || !NO_QUEUE_FIELD.test(e.message)) throw e;
        this.queues = false;
        return this.graphql(mergeQuery(chunk, false));
      }
    };
    const read = inBatches(prs, MERGE_BATCH, (chunk) => {
      const d = ask(chunk);
      return chunk.flatMap((r, j) => {
        const n = d[`t${j}`]?.pullRequest;
        if (!n) return [];
        const queued = typeof n.isInMergeQueue === "boolean" ? { queued: n.isInMergeQueue as boolean } : {};
        return [[prKey(r), { mergeable: n.mergeable as string, mergeState: n.mergeStateStatus as string, ...queued }] as const];
      });
    });
    return new Map(read);
  }

  details(prs: PrRef[]): PrSnap[] {
    const read = (chunk: PrRef[]): Node[] => {
      try {
        return this.aliased(detailQuery(chunk, this.queues), chunk.length);
      } catch (e) {
        if (!this.queues || !(e instanceof GitHubError) || !NO_QUEUE_FIELD.test(e.message)) throw e;
        this.queues = false;
        return this.aliased(detailQuery(chunk, false), chunk.length);
      }
    };
    return inBatches(prs, DETAIL_BATCH, read).map((n) => {
      this.restOfChecks(n);
      const snap = toSnap(n);
      const removed = removalOf(n);
      if (!removed) return snap;
      const checks = removed.reason === "failed_checks" ? this.groupChecks(snap, removed.at) : [];
      return { ...snap, dequeued: { ...removed, checks } };
    });
  }

  /** Reads the checks past a full read's first 100 into it, so what each says is known. What can't be read (GitHub
   *  didn't answer, the head moved, or there are more than CHECK_PAGES pages) stays unlisted, as `moreChecks`. */
  private restOfChecks(n: Node): void {
    const contexts = n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
    const pr = { owner: n.repository?.owner?.login, name: n.repository?.name, number: n.number };
    for (let page = 1; page < CHECK_PAGES && contexts?.pageInfo?.hasNextPage && contexts.pageInfo.endCursor; page++) {
      let next: Node;
      try {
        next = this.graphql(checksQuery(pr, contexts.pageInfo.endCursor)).repository?.pullRequest;
      } catch (e) {
        if (e instanceof GitHubError) return;
        throw e;
      }
      const more = next?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
      if (!more || next.headRefOid !== n.headRefOid) return;
      contexts.nodes.push(...more.nodes);
      contexts.pageInfo = more.pageInfo;
    }
  }

  /** Each removal's merge group checks, by PR and removal: read once. */
  private readonly groups = new Map<string, Check[]>();
  /** The checks of the merge group the queue last ran for a PR before taking it out (`removedAt`): its Actions run on
   *  `gh-readonly-queue/<base>/pr-<n>-…` names the group's commit, whose check runs say what failed. None when that
   *  can't be read: the removal is still a finding, without its jobs. */
  private groupChecks(p: PrSnap, removedAt: string): Check[] {
    const key = `${prKey(p)}@${removedAt}`;
    const had = this.groups.get(key);
    if (had) return had;
    const base = `repos/${p.owner}/${p.name}`;
    const prefix = `gh-readonly-queue/${p.baseRef}/pr-${p.number}-`;
    try {
      const runs = ((this.rest("GET", `${base}/actions/runs?event=merge_group&per_page=100`)?.workflow_runs ?? []) as Node[])
        .filter((r) => String(r.head_branch ?? "").startsWith(prefix) && r.head_sha && at(r.created_at) <= at(removedAt))
        .sort((a, b) => at(b.created_at) - at(a.created_at));
      const sha = runs[0]?.head_sha as string | undefined;
      if (!sha) return [];
      const checks = groupChecksOf(
        (this.rest("GET", `${base}/commits/${sha}/check-runs?filter=latest&per_page=100`)?.check_runs ?? []) as Node[],
      );
      this.groups.set(key, checks);
      return checks;
    } catch {
      return [];
    }
  }

  prState(pr: PrRef): PrSnap["state"] | null {
    const d = this.graphql(
      `query($o: String!, $n: String!) { repository(owner: $o, name: $n) { pullRequest(number: ${Math.trunc(pr.number)}) { state } } }`,
      { o: pr.owner, n: pr.name },
    );
    const state = d.repository?.pullRequest?.state as string | undefined;
    return state === "OPEN" || state === "MERGED" || state === "CLOSED" ? state : null;
  }

  mergeBuild(pr: PrRef): MergeBuild | null {
    const d = this.graphql(
      `query($o: String!, $n: String!) { repository(owner: $o, name: $n) { pullRequest(number: ${Math.trunc(pr.number)}) { merged mergeCommit { oid statusCheckRollup { contexts(first: 50) { nodes {
    __typename ... on CheckRun { name conclusion status startedAt detailsUrl steps(first: 30) { nodes { name conclusion } } } ... on StatusContext { context state targetUrl createdAt } } } } } } } }`,
      { o: pr.owner, n: pr.name },
    );
    const p = d.repository?.pullRequest;
    const sha = p?.merged ? (p.mergeCommit?.oid as string | undefined) : undefined;
    return sha ? { sha, checks: checksOf(p.mergeCommit?.statusCheckRollup?.contexts?.nodes ?? []) } : null;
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
    // GitHub refuses the whole review ("Line could not be resolved") if one inline comment is outside the diff, so
    // those go into the body. Without the diff (too large to send), try all inline, then all in the body: a refused
    // review was never created, so sending it again is safe.
    const diff = review.comments.length ? this.prDiff(prId) : null;
    const r = diff === null ? review : fitToDiff(review, diff);
    const post = (x: typeof r) => {
      // gh's -F would split a JSON variable, so the inline comments go in as an escaped literal.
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
  /** GitHub has no API for its own attachments, so the file is committed onto the repo's media branch (one commit per
   *  file, on top of the last) and linked by commit: github.com shows it to whoever can read the repo, private ones
   *  included. A race with another upload is retried on the new head. */
  attach(repo: { owner: string; name: string }, file: { name: string; bytes: Buffer }): string {
    const base = `repos/${repo.owner}/${repo.name}`;
    const blob = this.rest("POST", `${base}/git/blobs`, { content: file.bytes.toString("base64"), encoding: "base64" }) as Node;
    const tree = this.rest("POST", `${base}/git/trees`, {
      tree: [{ path: file.name, mode: "100644", type: "blob", sha: blob.sha }],
    }) as Node;
    for (let attempt = 1; ; attempt++) {
      const head = (this.rest("GET", `${base}/git/ref/heads/${MEDIA_BRANCH}`, undefined, { ok404: true }) as Node | null)?.object?.sha;
      const commit = this.rest("POST", `${base}/git/commits`, {
        message: MEDIA_COMMIT,
        tree: tree.sha,
        parents: head ? [head] : [],
      }) as Node;
      try {
        if (head) this.rest("PATCH", `${base}/git/refs/heads/${MEDIA_BRANCH}`, { sha: commit.sha, force: false });
        else this.rest("POST", `${base}/git/refs`, { ref: `refs/heads/${MEDIA_BRANCH}`, sha: commit.sha });
      } catch (e) {
        if (attempt < 3 && /HTTP 422/.test((e as Error).message)) continue;
        throw e;
      }
      return `https://${this.host}/${repo.owner}/${repo.name}/blob/${commit.sha}/${file.name}?raw=true`;
    }
  }
  /** The GitHub Actions runs behind the failing checks (their URLs name them), each re-run for its failed jobs. With
   *  `beyondSha`, also every failed run on that commit (`gh run list`): a failure past the checks the read lists. */
  rerunFailed(pr: PrRef, failed: Check[], beyondSha?: string): string[] {
    const repo = `${this.host === "github.com" ? "" : `${this.host}/`}${pr.owner}/${pr.name}`;
    const env = this.env();
    const runOf = (x: Check) => /\/actions\/runs\/(\d+)/.exec(x.url ?? "")?.[1];
    const runs = new Set(failed.map(runOf).filter((x): x is string => !!x));
    if (beyondSha) {
      const r = run(this.bin, ["run", "list", "-c", beyondSha, "-s", "failure", "-L", "100", "--json", "databaseId", "-R", repo], {
        timeoutMs: 60_000,
        env,
      });
      if (!r.ok) throw new GitHubError(`run list ${beyondSha.slice(0, 10)}: ${r.stderr.trim()}`);
      for (const x of JSON.parse(r.stdout || "[]") as { databaseId: number }[]) runs.add(String(x.databaseId));
    }
    const going = new Set<string>();
    for (const id of runs) {
      const r = run(this.bin, ["run", "rerun", id, "--failed", "-R", repo], { timeoutMs: 60_000, env });
      if (r.ok) continue;
      if (!this.runGoing(pr, id)) throw new GitHubError(`rerun ${id}: ${r.stderr.trim()}`);
      going.add(id);
    }
    const reran = [...runs].filter((id) => !going.has(id));
    if (going.size)
      throw new StillRunning(
        `run ${[...going].join(", ")} is still going: GitHub re-runs a run's failed jobs only once all of it has ended`,
        reran,
        failed.filter((x) => going.has(runOf(x) ?? "")),
      );
    return reran;
  }
  /** Whether an Actions run is still going by itself (one waiting on someone's approval isn't). */
  private runGoing(pr: PrRef, id: string): boolean {
    try {
      const status = this.rest("GET", `repos/${pr.owner}/${pr.name}/actions/runs/${id}`)?.status;
      return ["in_progress", "queued", "pending", "requested"].includes(String(status));
    } catch {
      return false;
    }
  }
  /** GitHub's "re-request review" is a review request to someone who already reviewed. */
  requestReview(pr: PrRef, logins: string[]): void {
    this.rest("POST", `repos/${pr.owner}/${pr.name}/pulls/${Math.trunc(pr.number)}/requested_reviewers`, { reviewers: logins });
  }
  othersPrs(repos: string[], o: { since?: string } = {}): OthersPr[] {
    const out: OthersPr[] = [];
    let after: string | null = null;
    let first = SEARCH_PAGE;
    for (let read = 0; repos.length && read < SEARCH_PAGES; ) {
      let d: Node;
      try {
        d = this.graphql(othersQuery({ repos, since: o.since, first, after }));
      } catch (e) {
        if (first <= MIN_PAGE || !isGateway(e)) throw e;
        first = Math.max(MIN_PAGE, Math.ceil(first / 2));
        continue;
      }
      read++;
      out.push(...(d.search?.nodes ?? []).filter((n: Node) => n?.number).map((n: Node) => toOthersPr(n, d.viewer.login)));
      after = d.search?.pageInfo?.hasNextPage ? (d.search.pageInfo.endCursor as string) : null;
      if (!after) break;
    }
    return out;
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
