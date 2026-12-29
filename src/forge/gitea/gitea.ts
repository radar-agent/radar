// Forgejo and Gitea, through their REST API (/api/v1, the same on both), with a token from Radar's vault. What differs
// from GitHub, and how Radar gets the same result:
//
//   - Review threads: neither has thread objects, only review comments with a file and line. Radar builds threads by
//     (path, line), oldest comment first.
//   - Replying: a reply is a new review comment at the same file and line, which the next read puts in the same thread.
//   - Resolving: Gitea has an endpoint; Forgejo doesn't. Where it's missing Radar replies "Resolved" with a hidden
//     marker, and reads a thread whose last comment carries it as resolved.
//   - Drafts: a `WIP:` title prefix.
//   - Mergeability: a boolean, read with the PR.
//   - CI: commit statuses (Forgejo Actions reports there too). Failed jobs re-run where the forge has the endpoint.
//
// Each call is one synchronous `curl`, with the token passed on stdin (never on the command line, where `ps` shows it).

import { run } from "../../lib/run.ts";
import { iso, nowMs } from "../../lib/time.ts";
import {
  type Check,
  type Forge,
  type ForgeCaps,
  ForgeError,
  type MergeBuild,
  type OthersPr,
  type PollResult,
  type PrRef,
  type PrSnap,
  prKey,
  RESOLVED_MARK,
  type Review,
  type Thread,
} from "../forge.ts";
import { MEDIA_BRANCH, MEDIA_COMMIT } from "../media.ts";

// biome-ignore lint/suspicious/noExplicitAny: the forge's JSON, read loosely field by field
type J = Record<string, any>;

export const WIP = /^\s*(\[wip\]|wip:|draft:)\s*/i;

export class GiteaForge implements Forge {
  readonly kind: "forgejo" | "gitea";
  readonly host: string;
  readonly caps: ForgeCaps;
  private readonly base: string;
  private readonly token: string;
  private viewer: string | null = null;

  constructor(o: { host: string; url?: string; token: string; kind: "forgejo" | "gitea" }) {
    this.kind = o.kind;
    this.host = o.host;
    this.base = (o.url ?? `https://${o.host}`).replace(/\/+$/, "");
    this.token = o.token;
    this.caps = {
      replyInThread: false,
      resolveThread: o.kind === "gitea" ? "native" : "marker",
      rerunFailed: o.kind === "forgejo",
      draft: "title-prefix",
      reviewRequests: true,
    };
  }

  /** Returns the parsed body; throws with the forge's message on an error status. */
  api(method: string, path: string, body?: unknown, o: { ok404?: boolean } = {}): J | J[] | null {
    // curl's config format: a quoted string, with \\, \" and \n escaped.
    const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
    const conf = [
      `url = ${q(`${this.base}/api/v1${path}`)}`,
      `request = ${q(method)}`,
      `header = ${q(`Authorization: token ${this.token}`)}`,
      `header = ${q("Accept: application/json")}`,
      ...(body === undefined ? [] : [`header = ${q("Content-Type: application/json")}`, `data-binary = ${q(JSON.stringify(body))}`]),
      "silent",
      "show-error",
      `write-out = ${q("\n%{http_code}")}`,
      "max-time = 60",
    ].join("\n");
    const r = run("curl", ["-K", "-"], { input: conf, timeoutMs: 70_000 });
    if (!r.ok && !r.stdout) throw new ForgeError(`${this.host}: ${r.stderr.trim() || "no answer"}`);
    const at = r.stdout.lastIndexOf("\n");
    const status = Number(r.stdout.slice(at + 1));
    const text = r.stdout.slice(0, at);
    if (status === 404 && o.ok404) return null;
    let data: J | J[] | null = null;
    try {
      data = text ? (JSON.parse(text) as J) : null;
    } catch {}
    if (status < 200 || status >= 300) {
      const why =
        (((data && !Array.isArray(data) && (data.message as string)) || text.slice(0, 200)).split("\n")[0] ?? "").trim() ||
        `HTTP ${status}`;
      throw new ForgeError(status === 401 || status === 403 ? `the token was refused (${why})` : `${this.host} ${method} ${path}: ${why}`);
    }
    return data;
  }
  /** Every page of a list. `of`: where the list is in the answer, when it isn't the answer itself. */
  private list(path: string, of: (body: J | J[] | null) => J[] = (b) => (b as J[] | null) ?? [], o: { ok404?: boolean } = {}): J[] {
    const out: J[] = [];
    for (let page = 1; page <= 10; page++) {
      const sep = path.includes("?") ? "&" : "?";
      const got = of(this.api("GET", `${path}${sep}limit=50&page=${page}`, undefined, o));
      out.push(...got);
      if (got.length < 50) break;
    }
    return out;
  }

  who(): string {
    if (!this.viewer) this.viewer = String((this.api("GET", "/user") as J).login);
    return this.viewer;
  }

  private snap(owner: string, name: string, p: J): PrSnap {
    const merged = Boolean(p.merged);
    return {
      owner,
      name,
      number: p.number,
      id: `pr:${owner}/${name}#${p.number}`,
      url: p.html_url,
      title: String(p.title ?? "").replace(WIP, ""),
      author: p.user?.login ?? "",
      state: merged ? "MERGED" : p.state === "closed" ? "CLOSED" : "OPEN",
      isDraft: Boolean(p.draft) || WIP.test(String(p.title ?? "")),
      headRef: p.head?.ref ?? "",
      headSha: p.head?.sha ?? "",
      headOwner: p.head?.repo?.owner?.login ?? null,
      baseRef: p.base?.ref ?? "",
      mergeable: p.mergeable === false ? "CONFLICTING" : "MERGEABLE",
      mergeState: p.mergeable === false ? "DIRTY" : "CLEAN",
      reviewDecision: null,
      updatedAt: p.updated_at ?? "",
      checks: [],
      threads: [],
      reviews: [],
      reviewRequested: (p.requested_reviewers ?? []).map((u: J) => u.login).filter(Boolean),
      ...(typeof p.changed_files === "number" ? { changedFiles: p.changed_files } : {}),
      ...(typeof p.body === "string" ? { body: p.body } : {}),
      ...(Array.isArray(p.labels) ? { labels: (p.labels as J[]).map((l) => String(l.name)) } : {}),
    };
  }

  poll(q: { repos: string[]; tracked: PrRef[] }): PollResult {
    const me = this.who();
    const ours: PrSnap[] = [];
    const asked: PrSnap[] = [];
    for (const slug of q.repos) {
      const [owner, name] = split(slug);
      for (const p of this.list(`/repos/${owner}/${name}/pulls?state=open`)) {
        const s = this.snap(owner, name, p);
        if (s.author === me) ours.push(s);
        else if (s.reviewRequested.includes(me)) asked.push(s);
      }
    }
    const tracked = new Map<string, PrSnap>();
    for (const t of q.tracked) {
      const p = this.api("GET", `/repos/${t.owner}/${t.name}/pulls/${t.number}`, undefined, { ok404: true }) as J | null;
      if (p) tracked.set(prKey(t), this.snap(t.owner, t.name, p));
    }
    return {
      viewer: me,
      rate: { remaining: 5000, limit: 5000, resetAt: iso(nowMs() + 3_600_000), cost: 0 },
      ours,
      reviewRequests: asked,
      tracked,
    };
  }

  mergeability(prs: PrRef[]): Map<string, { mergeable: string; mergeState: string }> {
    const out = new Map<string, { mergeable: string; mergeState: string }>();
    for (const r of prs) {
      const p = this.api("GET", `/repos/${r.owner}/${r.name}/pulls/${r.number}`, undefined, { ok404: true }) as J | null;
      if (p)
        out.set(prKey(r), {
          mergeable: p.mergeable === false ? "CONFLICTING" : "MERGEABLE",
          mergeState: p.mergeable === false ? "DIRTY" : "CLEAN",
        });
    }
    return out;
  }

  details(prs: PrRef[]): PrSnap[] {
    return prs.flatMap((r) => {
      const p = this.api("GET", `/repos/${r.owner}/${r.name}/pulls/${r.number}`, undefined, { ok404: true }) as J | null;
      if (!p) return [];
      const s = this.snap(r.owner, r.name, p);
      s.checks = this.checks(r.owner, r.name, s.headSha);
      const reviews = this.list(`/repos/${r.owner}/${r.name}/pulls/${r.number}/reviews`);
      s.reviews = reviews
        .filter((x) => x.state !== "PENDING")
        .map(
          (x): Review => ({
            id: String(x.id),
            author: x.user?.login ?? "",
            state: reviewState(String(x.state)),
            body: x.body ?? "",
            at: x.submitted_at ?? "",
            commit: x.commit_id ?? null,
          }),
        );
      const comments = reviews
        .filter((x) => Number(x.comments_count ?? 1) > 0 && x.state !== "PENDING")
        .flatMap((x) => (this.api("GET", `/repos/${r.owner}/${r.name}/pulls/${r.number}/reviews/${x.id}/comments`) as J[] | null) ?? []);
      s.threads = threadsOf(r, comments, s.headSha);
      s.reviewDecision = decision(s.reviews);
      return [s];
    });
  }

  private checks(owner: string, name: string, sha: string): Check[] {
    if (!sha) return [];
    const statuses = this.list(`/repos/${owner}/${name}/commits/${sha}/status`, (b) => ((b as J | null)?.statuses as J[]) ?? [], {
      ok404: true,
    });
    // One status per context, the newest (the API lists them all, newest first).
    const seen = new Set<string>();
    return statuses
      .filter((x) => {
        if (seen.has(x.context)) return false;
        seen.add(x.context);
        return true;
      })
      .map((x) => ({
        name: x.context,
        state:
          x.status === "success"
            ? "pass"
            : x.status === "pending"
              ? "pending"
              : x.status === "skipped"
                ? "skipped"
                : x.status === "warning"
                  ? "pass"
                  : "fail",
        url: x.target_url || null,
      }));
  }

  /** A reply: a comment review at the thread's file and line, which the next read files under the same thread. */
  reply(threadId: string, body: string): void {
    const t = parseThread(threadId);
    this.api("POST", `/repos/${t.owner}/${t.name}/pulls/${t.number}/reviews`, {
      event: "COMMENT",
      body: "",
      comments: [{ path: t.path, new_position: t.line, body }],
    });
  }

  resolve(threadId: string): void {
    const t = parseThread(threadId);
    if (this.caps.resolveThread === "native") {
      const done = this.api("POST", `/repos/${t.owner}/${t.name}/pulls/comments/${t.comment}/resolve`, {}, { ok404: true });
      if (done !== null) return;
    }
    this.reply(threadId, `Resolved. ${RESOLVED_MARK}`);
  }

  comment(prId: string, body: string): void {
    const p = parsePr(prId);
    this.api("POST", `/repos/${p.owner}/${p.name}/issues/${p.number}/comments`, { body });
  }

  review(
    prId: string,
    r: { event: "COMMENT" | "REQUEST_CHANGES" | "APPROVE"; body: string; comments: { path: string; line: number; body: string }[] },
  ): string {
    const p = parsePr(prId);
    const out = this.api("POST", `/repos/${p.owner}/${p.name}/pulls/${p.number}/reviews`, {
      event: r.event === "APPROVE" ? "APPROVED" : r.event,
      body: r.body,
      comments: r.comments.map((c) => ({ path: c.path, new_position: c.line, body: c.body })),
    }) as J;
    return String(out.html_url ?? `${this.base}/${p.owner}/${p.name}/pulls/${p.number}`);
  }

  /** The Actions runs behind the failing statuses (their links name the run's number in the repo): each run's failed
   *  jobs, re-run by their ids (Forgejo 17). */
  rerunFailed(pr: PrRef, failed: Check[]): string[] {
    const numbers = [...new Set(failed.map((c) => /\/actions\/runs\/(\d+)/.exec(c.url ?? "")?.[1]).filter((x): x is string => !!x))];
    const rerun: string[] = [];
    for (const n of numbers) {
      const runs =
        ((this.api("GET", `/repos/${pr.owner}/${pr.name}/actions/runs?run_number=${n}`) as J | null)?.workflow_runs as J[] | undefined) ??
        [];
      for (const r of runs.filter((x) => String(x.index_in_repo ?? n) === n)) {
        const jobs = (this.api("GET", `/repos/${pr.owner}/${pr.name}/actions/runs/${r.id}/jobs`) as J | J[] | null) ?? [];
        const list = (Array.isArray(jobs) ? jobs : (((jobs as J).jobs as J[] | undefined) ?? [])) as J[];
        for (const j of list.filter((x) => /fail|error|cancel/i.test(String(x.status)))) {
          this.api("POST", `/repos/${pr.owner}/${pr.name}/actions/jobs/${j.id}/rerun`, {});
          rerun.push(String(j.id));
        }
      }
    }
    return rerun;
  }

  /** A review request to someone who already reviewed asks them again. */
  requestReview(pr: PrRef, logins: string[]): void {
    this.api("POST", `/repos/${pr.owner}/${pr.name}/pulls/${pr.number}/requested_reviewers`, { reviewers: logins });
  }

  /** The API doesn't say what standing an author has, so only a branch in the repo itself (its author can push there)
   *  counts as trusted. Each PR costs a request for its reviews. */
  othersPrs(repos: string[], o: { since?: string } = {}): OthersPr[] {
    const me = this.who();
    const since = o.since ? Temporal.Instant.from(o.since).epochMilliseconds : 0;
    return repos.flatMap((slug) => {
      const [owner, name] = split(slug);
      return this.list(`/repos/${owner}/${name}/pulls?state=open&sort=newest`).flatMap((p): OthersPr[] => {
        const s = this.snap(owner, name, p);
        if (s.author === me || s.isDraft || Temporal.Instant.from(p.created_at).epochMilliseconds < since) return [];
        const reviews = this.list(`/repos/${owner}/${name}/pulls/${s.number}/reviews`).filter((x) => x.state !== "PENDING");
        const on = [...s.reviewRequested, ...reviews.map((x) => String(x.user?.login ?? ""))].filter((l) => l && l !== s.author);
        return [
          {
            owner,
            name,
            number: s.number,
            url: s.url,
            title: s.title,
            author: { login: s.author },
            trusted: s.headOwner?.toLowerCase() === owner.toLowerCase(),
            isDraft: s.isDraft,
            createdAt: p.created_at,
            viewer: me,
            reviewers: [...new Set(on)].map((login) => ({ login })),
          },
        ];
      });
    });
  }

  /** The issue-labels API takes ids: the repo's labels are read once, and a missing name is refused. */
  label(pr: PrRef, o: { add: string[]; remove: string[] }): void {
    const all = ((this.api("GET", `/repos/${pr.owner}/${pr.name}/labels?limit=200`) as J[] | null) ?? []) as J[];
    const idOf = (name: string) => {
      const l = all.find((x) => String(x.name).toLowerCase() === name.toLowerCase());
      if (!l) throw new Error(`${pr.owner}/${pr.name} has no label "${name}"`);
      return Number(l.id);
    };
    const add = o.add.map(idOf);
    const remove = o.remove.map(idOf);
    if (add.length) this.api("POST", `/repos/${pr.owner}/${pr.name}/issues/${pr.number}/labels`, { labels: add });
    for (const id of remove)
      this.api("DELETE", `/repos/${pr.owner}/${pr.name}/issues/${pr.number}/labels/${id}`, undefined, { ok404: true });
  }

  repoForPr(owner: string, name: string, head: string) {
    const repo = this.api("GET", `/repos/${owner}/${name}`) as J;
    const open = this.list(`/repos/${owner}/${name}/pulls?state=open`).find((p) => p.head?.ref === head);
    return {
      id: `repo:${owner}/${name}`,
      defaultBranch: String(repo.default_branch ?? "main"),
      open: open ? { number: open.number as number, url: open.html_url as string } : null,
    };
  }

  openPr(o: { repositoryId: string; base: string; head: string; title: string; body: string; draft: boolean }) {
    const [owner, name] = split(o.repositoryId.replace(/^repo:/, ""));
    const p = this.api("POST", `/repos/${owner}/${name}/pulls`, {
      base: o.base,
      head: o.head,
      title: o.draft ? `WIP: ${o.title}` : o.title,
      body: o.body,
    }) as J;
    return { id: `pr:${owner}/${name}#${p.number}`, number: p.number as number, url: p.html_url as string };
  }
  prState(pr: PrRef): PrSnap["state"] | null {
    const p = this.api("GET", `/repos/${pr.owner}/${pr.name}/pulls/${pr.number}`, undefined, { ok404: true }) as J | null;
    if (!p) return null;
    return p.merged ? "MERGED" : p.state === "closed" ? "CLOSED" : "OPEN";
  }
  mergeBuild(pr: PrRef): MergeBuild | null {
    const p = this.api("GET", `/repos/${pr.owner}/${pr.name}/pulls/${pr.number}`, undefined, { ok404: true }) as J | null;
    const sha = p?.merged ? String(p.merge_commit_sha ?? "") : "";
    return sha ? { sha, checks: this.checks(pr.owner, pr.name, sha) } : null;
  }
  closePr(prId: string): void {
    const p = parsePr(prId);
    this.api("PATCH", `/repos/${p.owner}/${p.name}/pulls/${p.number}`, { state: "closed" });
  }
  readyPr(prId: string): void {
    const p = parsePr(prId);
    const cur = this.api("GET", `/repos/${p.owner}/${p.name}/pulls/${p.number}`) as J;
    const title = String(cur.title ?? "");
    if (WIP.test(title)) this.api("PATCH", `/repos/${p.owner}/${p.name}/pulls/${p.number}`, { title: title.replace(WIP, "") });
  }
  editPr(prId: string, o: { title?: string; body?: string }): void {
    const p = parsePr(prId);
    const patch: J = {};
    if (o.body !== undefined) patch.body = o.body;
    if (o.title !== undefined) {
      // A draft keeps its WIP prefix.
      const cur = String((this.api("GET", `/repos/${p.owner}/${p.name}/pulls/${p.number}`) as J).title ?? "");
      patch.title = WIP.test(cur) ? `WIP: ${o.title}` : o.title;
    }
    if (Object.keys(patch).length) this.api("PATCH", `/repos/${p.owner}/${p.name}/pulls/${p.number}`, patch);
  }
  /** The file is committed onto the repo's media branch (cut from the default branch the first time) and linked there.
   *  Its name is unique by content, so a file already on the branch is the same file. */
  attach(repo: { owner: string; name: string }, file: { name: string; bytes: Buffer }): string {
    const r = `/repos/${repo.owner}/${repo.name}`;
    const url = `${this.base}/${repo.owner}/${repo.name}/raw/branch/${MEDIA_BRANCH}/${file.name}`;
    if (this.api("GET", `${r}/contents/${file.name}?ref=${MEDIA_BRANCH}`, undefined, { ok404: true })) return url;
    const there = this.api("GET", `${r}/branches/${MEDIA_BRANCH}`, undefined, { ok404: true });
    this.api("POST", `${r}/contents/${file.name}`, {
      content: file.bytes.toString("base64"),
      message: MEDIA_COMMIT,
      ...(there ? { branch: MEDIA_BRANCH } : { new_branch: MEDIA_BRANCH }),
    });
    return url;
  }
}

const split = (slug: string): [string, string] => {
  const i = slug.lastIndexOf("/");
  return [slug.slice(0, i), slug.slice(i + 1)];
};

function parsePr(id: string): PrRef {
  const m = /^pr:(.+)\/([^/#]+)#(\d+)$/.exec(id);
  if (!m) throw new ForgeError(`not a pull request id: ${id}`);
  return { owner: m[1] as string, name: m[2] as string, number: Number(m[3]) };
}

/** A thread's id carries what a reply needs: the PR, its first comment, and its file and line. */
export const threadId = (pr: PrRef, comment: string | number, path: string, line: number) =>
  `th:${pr.owner}/${pr.name}#${pr.number}:${comment}:${line}:${encodeURIComponent(path)}`;
function parseThread(id: string): PrRef & { comment: string; line: number; path: string } {
  const m = /^th:(.+)\/([^/#]+)#(\d+):(\d+):(\d+):(.+)$/.exec(id);
  if (!m) throw new ForgeError(`not a review thread id: ${id}`);
  return {
    owner: m[1] as string,
    name: m[2] as string,
    number: Number(m[3]),
    comment: m[4] as string,
    line: Number(m[5]),
    path: decodeURIComponent(m[6] as string),
  };
}

const reviewState = (s: string) =>
  s === "APPROVED" ? "APPROVED" : s === "REQUEST_CHANGES" ? "CHANGES_REQUESTED" : s === "COMMENT" ? "COMMENTED" : s;

/** The overall verdict, as GitHub's reviewDecision: each reviewer's latest approval or request for changes counts. */
function decision(reviews: Review[]): string | null {
  const last = new Map<string, string>();
  for (const r of reviews) if (r.state === "APPROVED" || r.state === "CHANGES_REQUESTED") last.set(r.author, r.state);
  const states = [...last.values()];
  return states.includes("CHANGES_REQUESTED") ? "CHANGES_REQUESTED" : states.includes("APPROVED") ? "APPROVED" : null;
}

/** Review comments grouped into threads by file and line, oldest first. A thread is resolved when the forge says so
 *  (`resolver`) or its last comment carries Radar's marker; outdated when it was made on another commit and the line
 *  is gone from the diff. */
export function threadsOf(pr: PrRef, comments: J[], headSha: string): Thread[] {
  const groups = new Map<string, J[]>();
  for (const c of [...comments].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
    const line = Number(c.position || c.original_position || 0);
    const k = `${c.path}\u0000${line}`;
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  return [...groups.values()].map((cs) => {
    const first = cs[0] as J;
    const last = cs.at(-1) as J;
    const line = Number(first.position || first.original_position || 0);
    return {
      id: threadId(pr, first.id as number, String(first.path ?? ""), line),
      path: first.path ?? null,
      line: line || null,
      isResolved: cs.some((c) => c.resolver) || String(last.body ?? "").includes(RESOLVED_MARK),
      isOutdated: !first.position && Boolean(first.commit_id) && first.commit_id !== headSha,
      comments: cs.map((c) => ({
        id: String(c.id),
        author: c.user?.login ?? "",
        body: c.body ?? "",
        url: c.html_url ?? "",
        at: c.created_at ?? "",
      })),
    };
  });
}
