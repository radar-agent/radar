// A forge is wherever a repo's pull requests live (GitHub, Forgejo, Gitea, GitLab). This is what Radar needs from
// each, with what each can do (`caps`); callers never ask which forge they're talking to. Where a forge can't do
// something, its adapter does the nearest thing and says so in `caps`. The types are Radar's: an adapter turns its
// forge's JSON into these.

import type { ForgeKind } from "../lib/config-sections.ts";

export type { ForgeKind };

/** `ignored`: the person leaves this check red in its repo (the repo's ignore_checks); set by core on a read, never by
 *  a forge. A failing check that's ignored isn't failing (`fails`). `required`: whether the base needs it to pass before
 *  a merge; absent when the forge doesn't say. */
export type Check = {
  name: string;
  state: "pass" | "fail" | "pending" | "skipped";
  url: string | null;
  ignored?: boolean;
  required?: boolean;
  /** Why the forge says a failure is its runner's, not the code's (it never started, or failed checking the code out or
   *  setting up), when it says so: a run again may pass where a fix has nothing to fix. Absent for any other result. */
  infra?: string;
  /** What the check says of its result (its output's title or summary), when the forge says. */
  summary?: string;
};
/** Whether a check fails and counts: failed, and not one the person leaves red. */
export const fails = (c: Check): boolean => c.state === "fail" && !c.ignored;
/** `trusted: false` when the forge says the author has no standing in the repo (on GitHub: not its owner, a member, a
 *  collaborator or an installed app). Such comments are shown, never turned into work: they would be a stranger's
 *  instructions to an agent with a shell. Absent when the forge doesn't say. */
export type ThreadComment = { id: string; author: string; body: string; url: string; at: string; trusted?: boolean };
export type Thread = {
  id: string;
  path: string | null;
  line: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  comments: ThreadComment[];
};
/** The merge queue took the PR out without merging it: when, why (`failed_checks`: a check on the merge group failed;
 *  `merge_conflict`: it didn't merge with what was ahead of it; `other`: anything else, such as taken out by hand), the
 *  head it tested, and the merge group's checks that failed, by name. */
export type QueueRemoval = { at: string; reason: "failed_checks" | "merge_conflict" | "other"; head: string; checks: Check[] };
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
  /** Files the PR changes against its base (its diff from where it branched). 0: the head has nothing the base lacks
   *  (its changes are already there). Absent when the forge doesn't say, or the read didn't ask. */
  changedFiles?: number | null;
  /** The PR's description, from a full read. Absent when the forge doesn't say. */
  body?: string;
  /** In its base's merge queue (with mergeability). Absent when the forge has no merge queue or doesn't say. */
  queued?: boolean;
  /** The merge queue's latest word on the PR, from a full read, when that was taking it out (and it hasn't gone back in
   *  since) on the head it has now. Absent when the forge has no merge queue, or doesn't say. */
  dequeued?: QueueRemoval;
  /** Its labels' names, from a full read. Absent when the forge doesn't say. */
  labels?: string[];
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
/** An open PR someone other than `viewer` wrote, and who is on it: `reviewers`, everyone asked by name to review it or
 *  who already has (not its author; a requested team isn't a person, so it isn't listed). `bot`: the forge says the
 *  account is an app. `trusted`: the author has standing in the repo, by what the forge says or because the branch is
 *  in the repo itself. */
export type OthersPr = PrRef & {
  url: string;
  title: string;
  author: { login: string; bot?: boolean };
  trusted: boolean;
  isDraft: boolean;
  createdAt: string;
  viewer: string;
  reviewers: { login: string; bot?: boolean }[];
};
/** A merged PR's commit on its base, and the checks reported on it so far (none yet: the build hasn't reported). */
export type MergeBuild = { sha: string; checks: Check[] };

/** What a forge can do. Callers branch on these, never on a forge's name. */
export type ForgeCaps = {
  /** A reply lands in the thread itself (GitHub, GitLab); otherwise it's a new comment at the same file and line. */
  replyInThread: boolean;
  /** native: the forge resolves threads; marker: Radar replies "Resolved" with a marker and reads it back as resolved. */
  resolveThread: "native" | "marker";
  rerunFailed: boolean;
  /** native drafts, or a `WIP:` / `Draft:` title prefix. */
  draft: "native" | "title-prefix";
  reviewRequests: boolean;
};

export class ForgeError extends Error {
  override name = "ForgeError";
}

/** Failed CI that can't run again yet, because the rest of its run is still going. */
export class StillRunning extends ForgeError {
  override name = "StillRunning";
  /** What was re-run all the same (run or job ids). */
  readonly reran: string[];
  /** The failures still waiting for their run to end. */
  readonly waiting: Check[];
  constructor(message: string, reran: string[], waiting: Check[]) {
    super(message);
    this.reran = reran;
    this.waiting = waiting;
  }
}

/** Everything Radar needs from a forge: the one read, and the actions. A fake in tests. */
export interface Forge {
  readonly kind: ForgeKind;
  /** The host it serves (github.com, git.home.lan). */
  readonly host: string;
  readonly caps: ForgeCaps;
  poll(q: { repos: string[]; tracked: PrRef[] }): PollResult;
  /** Whether each PR merges cleanly, keyed by prKey: asked only for the PRs Radar follows. `queued`: in its base's
   *  merge queue, where the forge has one. */
  mergeability(prs: PrRef[]): Map<string, { mergeable: string; mergeState: string; queued?: boolean }>;
  /** Full reads (checks, threads, reviews) for the PRs whose fingerprint moved. */
  details(prs: PrRef[]): PrSnap[];
  /** One PR's state as the forge has it now (one light request), or null when the forge has no such PR. What the
   *  conductor asks before starting work tied to a PR. */
  prState(pr: PrRef): PrSnap["state"] | null;
  /** The build of a merged PR on its base: the commit the merge left there (a merge, squash or rebased commit) and
   *  the checks on it (one light request). Null when the PR isn't merged, or the forge names no such commit. */
  mergeBuild(pr: PrRef): MergeBuild | null;
  reply(threadId: string, body: string): void;
  resolve(threadId: string): void;
  comment(prId: string, body: string): void;
  review(
    prId: string,
    r: { event: "COMMENT" | "REQUEST_CHANGES" | "APPROVE"; body: string; comments: { path: string; line: number; body: string }[] },
  ): string;
  /** Re-runs the CI behind `failed` (the PR's failing checks); returns what it re-ran (run or job ids). With
   *  `beyondSha`, a failure the read didn't list (past the checks it reads) counts too: every failed CI run on that
   *  commit is re-run, where the forge can list them. Throws `StillRunning` when some can't run again until their CI
   *  run ends, having re-run the rest. */
  rerunFailed(pr: PrRef, failed: Check[], beyondSha?: string): string[];
  /** Asks these reviewers (logins) to review the PR again: a reviewer who already reviewed gets the forge's own
   *  re-request. Optional: a forge without it can't, and Radar says so. */
  requestReview?(pr: PrRef, logins: string[]): void;
  /** Open PRs in these repos that someone else wrote, newest first, with who is on each (`since`: only those opened at or
   *  after this ISO time). Optional: a forge without it can't find PRs nobody is reviewing. */
  othersPrs?(repos: string[], o?: { since?: string }): OthersPr[];
  /** Adds and removes labels on a PR, by name (a label that doesn't exist on the repo is an error, never created). */
  label(pr: PrRef, o: { add: string[]; remove: string[] }): void;
  /** The repository's id and default branch, and an open PR from `head` if there is one: one read before opening. */
  repoForPr(owner: string, name: string, head: string): { id: string; defaultBranch: string; open: { number: number; url: string } | null };
  openPr(o: { repositoryId: string; base: string; head: string; title: string; body: string; draft: boolean }): {
    id: string;
    number: number;
    url: string;
  };
  closePr(prId: string): void;
  readyPr(prId: string): void;
  editPr(prId: string, o: { title?: string; body?: string }): void;
  /** Hosts a screenshot or recording on the repo (on its `MEDIA_BRANCH`, src/forge/media.ts) and returns the URL
   *  markdown links to. `name` is the file's name there, unique by its content. Core has already checked the bytes. */
  attach(repo: { owner: string; name: string }, file: { name: string; bytes: Buffer }): string;
  /** The forge a repo's PRs are on, when this one stands for several (the router). */
  forRepo?(owner: string, name: string): Forge;
}

export const prKey = (p: { owner: string; name: string; number: number }) => `${p.owner}/${p.name}#${p.number}`;

/** What decides whether a PR needs a full read: any change here, and only here, costs a detail request. */
export const fingerprint = (p: PrSnap & { rollup?: string | null; counts?: string }) =>
  [p.state, p.isDraft, p.headSha, p.mergeable, p.mergeState, p.reviewDecision, p.rollup ?? "", p.counts ?? "", p.updatedAt].join("|") +
  (p.queued ? "|queued" : "");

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

/** A review fitted to its diff: comments on lines the diff has stay inline; the rest move into the body, by file and
 *  line, so the forge accepts the review. */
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
