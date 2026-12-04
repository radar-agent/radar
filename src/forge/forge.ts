// A forge is wherever a repo's pull requests live: GitHub (github.com or Enterprise), Forgejo, Gitea, GitLab. Radar
// needs the same few things from each (docs/plans/machines.md, section 4): find PRs, read their checks, review threads
// and reviews, open, edit, close and mark them ready, reply in and resolve threads, comment, review, and re-run failed
// CI. This is that list, with what each forge can do (`caps`). The PR follower, the shepherd and the review rounds sit
// above it and never ask which forge they're talking to; where a forge can't do something, its adapter does the
// nearest thing and says so in `caps`.
//
// The types are Radar's, not any forge's: an adapter turns its forge's JSON into these.

import type { ForgeKind } from "../lib/config-sections.ts";

export type { ForgeKind };

export type Check = { name: string; state: "pass" | "fail" | "pending" | "skipped"; url: string | null };
/** `trusted: false` when the forge says the author has no standing in the repo (on GitHub: not its owner, a member or a
 *  collaborator, and not an app installed on it). Anyone can comment on a public repo's PR, so what such an account
 *  writes is shown, never turned into work: it would be a stranger's instructions to an agent with a shell. Absent when
 *  the forge doesn't say. */
export type ThreadComment = { id: string; author: string; body: string; url: string; at: string; trusted?: boolean };
export type Thread = {
  id: string;
  path: string | null;
  line: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  comments: ThreadComment[];
};
export type Review = { id: string; author: string; state: string; body: string; at: string; commit: string | null; trusted?: boolean };
export type PrSnap = {
  owner: string;
  name: string;
  number: number;
  id: string;
  url: string;
  title: string;
  author: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  headRef: string;
  headSha: string;
  headOwner: string | null;
  baseRef: string;
  mergeable: string;
  mergeState: string;
  reviewDecision: string | null;
  updatedAt: string;
  checks: Check[];
  threads: Thread[];
  reviews: Review[];
  reviewRequested: string[];
};
export type RateLimit = { remaining: number; limit: number; resetAt: string; cost: number };
/** A PR from the light read: everything but checks, threads and reviews (empty until `details` fills them). `errors`:
 *  forges that couldn't be read this time (the others' results still count). */
export type PollResult = {
  viewer: string;
  rate: RateLimit;
  ours: PrSnap[];
  reviewRequests: PrSnap[];
  tracked: Map<string, PrSnap>;
  errors?: string[];
};
export type PrRef = { owner: string; name: string; number: number };

/** What a forge can do. Callers branch on these, never on a forge's name. */
export type ForgeCaps = {
  /** A reply lands in the thread itself (GitHub, GitLab); otherwise it's a new comment at the same file and line. */
  replyInThread: boolean;
  /** native: the forge resolves threads; marker: Radar replies "Resolved" with a marker and reads it back as resolved. */
  resolveThread: "native" | "marker";
  /** Failed CI can be re-run from Radar. */
  rerunFailed: boolean;
  /** native drafts, or a `WIP:` / `Draft:` title prefix. */
  draft: "native" | "title-prefix";
  /** The forge can say which PRs ask for the person's review. */
  reviewRequests: boolean;
};

export class ForgeError extends Error {
  override name = "ForgeError";
}

/** Everything Radar needs from a forge: the one read, and the actions. A fake in tests. */
export interface Forge {
  readonly kind: ForgeKind;
  /** The host it serves (github.com, git.home.lan). */
  readonly host: string;
  readonly caps: ForgeCaps;
  poll(q: { repos: string[]; tracked: PrRef[] }): PollResult;
  /** Whether each PR merges cleanly, keyed by prKey: asked only for the PRs Radar follows. */
  mergeability(prs: PrRef[]): Map<string, { mergeable: string; mergeState: string }>;
  /** Full reads (checks, threads, reviews) for the PRs whose fingerprint moved. */
  details(prs: PrRef[]): PrSnap[];
  reply(threadId: string, body: string): void;
  resolve(threadId: string): void;
  comment(prId: string, body: string): void;
  review(
    prId: string,
    r: { event: "COMMENT" | "REQUEST_CHANGES" | "APPROVE"; body: string; comments: { path: string; line: number; body: string }[] },
  ): string;
  /** Re-runs the CI behind `failed` (the PR's failing checks); returns what it re-ran (run or job ids). */
  rerunFailed(pr: PrRef, failed: Check[]): string[];
  /** Adds and removes labels on a PR, by name (a label that doesn't exist on the repo is an error, never created). */
  label(pr: PrRef, o: { add: string[]; remove: string[] }): void;
  /** The repository's id and default branch, and an open PR from `head` if there is one: one read before opening. */
  repoForPr(owner: string, name: string, head: string): { id: string; defaultBranch: string; open: { number: number; url: string } | null };
  /** Opens a pull request; returns its id, number and URL. */
  openPr(o: { repositoryId: string; base: string; head: string; title: string; body: string; draft: boolean }): {
    id: string;
    number: number;
    url: string;
  };
  closePr(prId: string): void;
  readyPr(prId: string): void;
  editPr(prId: string, o: { title?: string; body?: string }): void;
  /** The forge a repo's PRs are on, when this one stands for several (the router). */
  forRepo?(owner: string, name: string): Forge;
}

export const prKey = (p: { owner: string; name: string; number: number }) => `${p.owner}/${p.name}#${p.number}`;

/** What decides whether a PR needs a full read: any change here, and only here, costs a detail request. */
export const fingerprint = (p: PrSnap & { rollup?: string | null }) =>
  [p.state, p.isDraft, p.headSha, p.mergeable, p.mergeState, p.reviewDecision, p.rollup ?? "", p.updatedAt].join("|");

type ReviewComment = { path: string; line: number; body: string };

/** The lines a unified diff lets a review comment on, per file: each hunk's lines on the new side (added and context).
 *  A forge only anchors an inline comment there, and refuses the whole review over one that isn't. */
export function commentableLines(diff: string): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  let file: [number, number][] | null = null;
  for (const l of diff.split("\n")) {
    const f = /^\+\+\+ (?:b\/(.*)|\/dev\/null)$/.exec(l);
    if (f) {
      file = f[1] === undefined ? null : [];
      if (f[1] !== undefined && file) out.set(f[1], file);
      continue;
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h && file) {
      const start = Number(h[1]);
      const count = h[2] === undefined ? 1 : Number(h[2]);
      if (count > 0) file.push([start, start + count - 1]);
    }
  }
  return out;
}

/** A review fitted to its diff: comments on lines the diff has stay inline; the rest go into the body, by file and
 *  line, so nothing the reviewer said is lost and the forge takes the review. */
export function fitToDiff<R extends { body: string; comments: ReviewComment[] }>(r: R, diff: string): R {
  const lines = commentableLines(diff);
  const fits = (c: ReviewComment) => (lines.get(c.path) ?? []).some(([a, b]) => c.line >= a && c.line <= b);
  return outOfDiff(
    r,
    r.comments.filter((c) => !fits(c)),
  );
}

/** `r` with `moved` (some of its comments) taken out of the inline comments and written into its body. */
export function outOfDiff<R extends { body: string; comments: ReviewComment[] }>(r: R, moved: ReviewComment[]): R {
  if (!moved.length) return r;
  const list = moved.map((c) => `- \`${c.path}:${c.line}\`: ${c.body.trim().replace(/\n/g, "\n  ")}`).join("\n");
  const body = [r.body.trim(), `On lines outside this PR's changes:\n\n${list}`].filter(Boolean).join("\n\n");
  return { ...r, body, comments: r.comments.filter((c) => !moved.includes(c)) };
}

/** The marker a forge without thread resolution leaves in its "resolved" reply, so the next read sees it resolved. */
export const RESOLVED_MARK = "<!-- radar:resolved -->";

/** A PR named as a URL (`https://<host>/<owner>/<name>/pull/<n>` on GitHub, `…/pulls/<n>` on Forgejo and Gitea, with
 *  or without a trailing /files or #fragment) or as `owner/name#n`. */
export function parsePrRef(ref: string): PrRef | null {
  const s = ref.trim();
  let m: RegExpExecArray | null = null;
  try {
    const u = new URL(s);
    m = /^\/([\w.-]+)\/([\w.-]+)\/pulls?\/(\d+)(?:\/.*)?$/.exec(u.pathname);
  } catch {
    m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(s);
  }
  return m ? { owner: m[1] as string, name: m[2] as string, number: Number(m[3]) } : null;
}
