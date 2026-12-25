// What's on a PR to work on, from one read and the PR's ledger: its findings (`workItems`), and which of them a round
// can act on now (`actionable`). The follower queues rounds on what's actionable and nothing else, and the step-back
// counts rounds only against it, so a PR waiting on a person (a re-review) or on the merge queue is never "not
// converging". Pure: no database, no forge.

import type { PrSnap, QueueRemoval, Review, Thread } from "../forge/forge.ts";
import { fails } from "../forge/forge.ts";
import type { Config, ShepherdTrigger } from "../lib/config.ts";

export type Item = { key: string; kind: "conflict" | "behind" | "check" | "thread" | "review" | "queue"; text: string; fp?: string };
/** A conflict with the base the git host doesn't see, found by a module (PR_CLASHES): the two merge cleanly, but can't
 *  both go as they are (a migration that now sorts before one the base gained). `key` names it, stable while it stands. */
export type Clash = { key: string; text: string };
/** A read as the follower keeps it: the forge's overall check state (`rollup`), whether it lists more checks than it
 *  read (`moreChecks`), and the conflicts the forge doesn't see (`clashes`) ride along. */
export type Read = PrSnap & { rollup?: string | null; moreChecks?: boolean; clashes?: Clash[] };
/** In conflict with its base: by the forge, or by a clash it doesn't see. */
export const conflicts = (p: Read): boolean => p.mergeable === "CONFLICTING" || p.mergeState === "DIRTY" || !!p.clashes?.length;
/** What became of each finding handed to rounds, by item key (the `pr_items` table). */
export type Ledger = Map<string, { rounds: number; disposition: string | null }>;

/** The shepherd trigger (prShepherdOn) a finding belongs to. A merge queue's removal is a conflict's when it didn't
 *  merge with what was ahead of it, and a check's otherwise. */
export const triggerOf = (i: Pick<Item, "kind" | "fp">): ShepherdTrigger =>
  i.kind === "queue"
    ? i.fp?.startsWith("queue:merge_conflict")
      ? "conflicts"
      : "checks"
    : i.kind === "check"
      ? "checks"
      : i.kind === "thread" || i.kind === "review"
        ? "reviews"
        : i.kind === "behind"
          ? "behind"
          : "conflicts";
/** What starts a round on the PR: its own list, or the prShepherdOn setting. */
export const triggersOf = (row: { shepherd_on: string | null }, cfg: Pick<Config, "prShepherdOn">): ShepherdTrigger[] =>
  row.shepherd_on ? (JSON.parse(row.shepherd_on) as ShepherdTrigger[]) : cfg.prShepherdOn;
/** Dispositions that take a finding out of rounds: decided not to change, sent to the person, or found already done
 *  by a round (until the lead rejects that). */
export const SET_ASIDE = ["skipped", "escalated", "already-done"];
/** Set aside as handled (not changed on purpose, or already done): what a reviewer's re-review can go ahead on. An
 *  escalated finding waits on the lead's decision instead. */
const SETTLED_ASIDE = ["skipped", "already-done"];

const BOTS = /\[bot\]$|^(coderabbitai|cursor|github-actions|codecov|sonarcloud|copilot-pull-request-reviewer)$/i;
export const isBot = (login: string) => BOTS.test(login);

/** A comment's text without the hidden HTML review bots wrap around it (CodeRabbit's markers, folded details). */
const plain = (s: string) =>
  s
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<details>[\s\S]*?<\/details>/gi, "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
export const clip = (s: string, n: number) => {
  const t = plain(s);
  return (t.length > n ? `${t.slice(0, n - 1)}…` : t).replace(/\s+\n/g, "\n").trim();
};

/** Whether a comment or review may become work: not one the forge says came from an outside account. */
export const counts = (c: { trusted?: boolean }) => c.trusted !== false;
/** The merge queue's removal of the PR, while it stands and a round can act on it: the PR is out of the queue, on the
 *  head the queue tested, and was taken out because a merge-group check failed or it didn't merge (not by hand). */
export const queueRejected = (p: Read): QueueRemoval | null => {
  const d = p.dequeued;
  return d && p.state === "OPEN" && !p.queued && d.reason !== "other" && d.head === p.headSha ? d : null;
};
/** The merge group's checks that failed, by name. */
export const queueFailing = (d: QueueRemoval): string[] => d.checks.filter((c) => c.state === "fail").map((c) => c.name);

/** A thread's latest comment that counts: what its key follows, so a stranger's reply doesn't bring it back. */
export const lastCounted = (t: Thread) => t.comments.filter(counts).at(-1);

/** The forge says a check fails that isn't among those the read lists (past the first 100): only the overall state
 *  shows it, and that counts a cancelled run as a failure, so it's read only when no listed check fails. */
export const beyondListed = (p: Read): boolean =>
  !p.checks.some((c) => c.state === "fail") && !!p.moreChecks && ["FAILURE", "ERROR"].includes(p.rollup ?? "");

/** Whether an open thread is work: someone with standing in the repo opened it and spoke last, and it isn't answered
 *  with only bots speaking since (a review bot re-running its analysis on the reply). */
function threadIsWork(t: Thread, viewer: string): boolean {
  // Only what people with standing in the repo wrote becomes work (ThreadComment.trusted): a thread an outside account
  // opened is left alone, and an outside reply doesn't bring a thread back or reach the brief.
  const opener = t.comments[0];
  const last = lastCounted(t);
  if (t.isResolved || t.isOutdated || !opener || !counts(opener) || !last || last.author === viewer) return false;
  const ours = t.comments.findLastIndex((x) => x.author === viewer);
  return !(
    ours > 0 &&
    t.comments
      .slice(ours + 1)
      .filter(counts)
      .every((x) => isBot(x.author))
  );
}
const threadKey = (t: Thread) => `thread:${t.id}:${lastCounted(t)?.id}`;

/** Each reviewer's latest verdict (approved, changes requested, dismissed), from someone with standing who isn't
 *  `viewer`: a later comment-only review doesn't take back a request for changes. */
export function verdicts(p: PrSnap, viewer?: string): Map<string, Review> {
  const out = new Map<string, Review>();
  for (const r of p.reviews)
    if (r.author !== viewer && counts(r) && ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)) out.set(r.author, r);
  return out;
}

/** An open thread someone with standing in the repo opened: feedback until resolved, or signed off. */
export const openThread = (t: Thread): boolean => !t.isResolved && !t.isOutdated && !!t.comments[0] && counts(t.comments[0]);
/** An open thread its opener has signed off: someone answered it, and the opener approved the PR after that answer. */
export function signedOff(p: PrSnap, t: Thread): boolean {
  const opener = t.comments[0];
  const last = lastCounted(t);
  if (!opener || !last || last.author === opener.author) return false;
  const v = verdicts(p).get(opener.author);
  const approved = v?.state === "APPROVED" ? instant(v.at) : null;
  const answered = instant(last.at);
  return approved !== null && answered !== null && approved > answered;
}
/** A forge's timestamp in epoch ms, or null when it has none. */
const instant = (at: string): number | null => {
  try {
    return Temporal.Instant.from(at).epochMilliseconds;
  } catch {
    return null;
  }
};
/** The threads that still hold a PR in feedback: open, and not signed off by their opener. */
export const feedbackThreads = (p: PrSnap): Thread[] => p.threads.filter((t) => openThread(t) && !signedOff(p, t));

/** Everything on a PR that needs a worker, each with a stable key (a new commit or a new comment makes a new key). */
export function workItems(p: Read, viewer: string): Item[] {
  const items: Item[] = [];
  if (p.mergeable === "CONFLICTING" || p.mergeState === "DIRTY")
    items.push({
      key: `conflict:${p.headSha}`,
      fp: "conflict",
      kind: "conflict",
      text: `Merge conflict with ${p.baseRef}: rebase onto ${p.baseRef} (never merge it in) and resolve.`,
    });
  for (const x of p.clashes ?? [])
    items.push({
      key: `clash:${x.key}:${p.headSha}`,
      fp: `clash:${x.key}`,
      kind: "conflict",
      text: `Conflicts with ${p.baseRef} where git sees none: ${x.text} Rebase onto ${p.baseRef} (never merge it in) and fix it.`,
    });
  if (p.mergeState === "BEHIND" && !conflicts(p))
    items.push({
      key: `behind:${p.headSha}`,
      fp: "behind",
      kind: "behind",
      text: `Behind ${p.baseRef}, which must be up to date to merge: rebase onto it.`,
    });
  const removed = queueRejected(p);
  if (removed) {
    // The removal is the finding, whatever head it lands on: the same reason and failing jobs again, after a round on
    // it, is that finding coming back.
    const failing = removed.checks.filter((c) => c.state === "fail");
    const fp = `queue:${removed.reason}${failing.length ? `:${queueFailing(removed).sort().join(",")}` : ""}`;
    const why =
      removed.reason === "merge_conflict"
        ? `it doesn't merge with ${p.baseRef} and the PRs ahead of it in the queue. Rebase onto ${p.baseRef} (never merge it in) and resolve.`
        : `${
            failing.length
              ? failing
                  .map(
                    (c) =>
                      `${c.name} failed on the merge group${c.url ? ` (${c.url})` : ""}${c.summary ? `: ${clip(c.summary, 400)}` : ""}`,
                  )
                  .join("; ")
              : "a check failed on the merge group (the git host didn't say which)"
          }. The merge group is this PR merged onto ${p.baseRef} with anything ahead of it: fix it here so it passes there too.`;
    items.push({ key: `${fp}@${removed.at}`, fp, kind: "queue", text: `The merge queue removed it: ${why}` });
  }
  for (const c of p.checks.filter(fails))
    items.push({
      key: `check:${c.name}:${p.headSha}`,
      fp: `check:${c.name}`,
      kind: "check",
      text: `Check failing: ${c.name}${c.url ? ` (${c.url})` : ""}`,
    });
  if (beyondListed(p))
    items.push({
      key: `check:*:${p.headSha}`,
      fp: "check:*",
      kind: "check",
      text: `A check is failing (one beyond the first 100 listed): ${p.url}/checks`,
    });
  for (const t of p.threads) {
    if (!threadIsWork(t, viewer) || signedOff(p, t)) continue;
    const opener = t.comments[0] as Thread["comments"][number];
    const last = lastCounted(t) as Thread["comments"][number];
    const where = t.path ? `${t.path}${t.line ? `:${t.line}` : ""}` : "the PR";
    const convo = last !== opener ? ` (latest from ${last.author}: ${clip(last.body, 400)})` : "";
    // The thread (by id) is the finding: a new comment on it after a round is that finding coming back.
    items.push({
      key: threadKey(t),
      fp: `thread:${t.id}`,
      kind: "thread",
      text: `Review thread ${t.id} at ${where}, from ${opener.author}${isBot(opener.author) ? " (a bot)" : ""}: ${clip(opener.body, 700)}${convo}`,
    });
  }
  const latest = new Map<string, (typeof p.reviews)[number]>();
  for (const r of p.reviews) if (r.author !== viewer && counts(r)) latest.set(r.author, r);
  for (const r of latest.values())
    if (r.state === "CHANGES_REQUESTED" && r.body.trim())
      items.push({
        key: `review:${r.id}`,
        // Each review is a finding of its own: a reviewer's next objection isn't their last one coming back.
        fp: `review:${r.id}`,
        kind: "review",
        text: `${r.author} requested changes: ${clip(r.body, 900)}`,
      });
  return items;
}

/** A reviewer whose latest verdict requests changes, and whether all of it is addressed: every thread they opened is
 *  resolved, outdated or answered, and their review's own words were worked by a round that pushed since (or set
 *  aside as not to change). Addressed, it waits on them to look again. */
export type ReviewWait = {
  reviewer: string;
  review: Review;
  bot: boolean;
  addressed: boolean;
  /** Their review's own words are worked (or set aside): a round has nothing more to do with them, whatever is left
   *  in their threads. */
  worked: boolean;
  /** Their threads that are no longer work, and how: what a re-request tells them. */
  handled: { thread: Thread; how: "resolved" | "outdated" | "answered" }[];
  /** Their review's words, set aside as not to change, with why. */
  notChanged: string | null;
};

/** Each reviewer whose latest verdict requests changes, with where their feedback stands. */
export function reviewWaits(p: Read, viewer: string, ledger: Ledger): ReviewWait[] {
  const out: ReviewWait[] = [];
  for (const [reviewer, review] of verdicts(p, viewer)) {
    if (review.state !== "CHANGES_REQUESTED") continue;
    const theirs = p.threads.filter((t) => t.comments[0]?.author === reviewer && counts(t.comments[0]));
    const open = theirs.filter((t) => threadIsWork(t, viewer) && !SETTLED_ASIDE.includes(ledger.get(threadKey(t))?.disposition ?? ""));
    const entry = ledger.get(`review:${review.id}`);
    const aside = SETTLED_ASIDE.includes(entry?.disposition ?? "");
    // The review's own words need a round that ran on them and pushed since (or a decision not to change them).
    const words = !review.body.trim() || aside || ((entry?.rounds ?? 0) >= 1 && !entry?.disposition && review.commit !== p.headSha);
    out.push({
      reviewer,
      review,
      bot: isBot(reviewer),
      addressed: !open.length && words,
      worked: words,
      handled: theirs
        .filter((t) => !open.includes(t))
        .map((thread) => ({ thread, how: thread.isResolved ? "resolved" : thread.isOutdated ? "outdated" : "answered" })),
      notChanged: aside ? review.body : null,
    });
  }
  return out;
}

/** What a PR waits on when nothing is left for a round: people to look again at changes they requested (every one of
 *  them addressed, and none a bot), or its base's merge queue. */
export type Awaits = { on: "rereview"; reviewers: string[] } | { on: "merge-queue" };

export type Actionable = {
  /** Every finding on the read, set aside or not. */
  all: Item[];
  /** What a round would act on now: open findings of kinds that start rounds here. None while the PR is in its base's
   *  merge queue (a push would take it out), and never a review's words a round already worked. */
  items: Item[];
  /** Open findings of kinds that don't start rounds here (its triggers), and failing checks that fail upstream too:
   *  shown, never worked. */
  unworked: Item[];
  /** Failing checks that fail upstream too (on the base, or on other PRs), by name, with where. */
  upstream: Map<string, string>;
  /** Each reviewer whose latest verdict requests changes, and whether it's addressed. */
  reviews: ReviewWait[];
  /** Nothing for a round, and the PR waits only on people's re-review or on the merge queue; null otherwise. */
  awaits: Awaits | null;
};

/** What's actionable on a PR: the one answer the follower queues rounds from and the step-back counts against. */
export function actionable(
  p: Read,
  viewer: string,
  ledger: Ledger,
  triggers: ShepherdTrigger[],
  failsUpstream: Map<string, string> = new Map(),
): Actionable {
  const all = workItems(p, viewer);
  const reviews = reviewWaits(p, viewer, ledger);
  const worked = new Set(reviews.filter((w) => w.worked).map((w) => `review:${w.review.id}`));
  const open = all.filter((i) => !SET_ASIDE.includes(ledger.get(i.key)?.disposition ?? "") && !worked.has(i.key));
  // A failing check that fails upstream too: no round here can fix it.
  const where = (i: Item) => (i.kind === "check" ? failsUpstream.get(i.fp?.slice("check:".length) ?? "") : undefined);
  const upstream = new Map<string, string>();
  for (const i of open) {
    const w = where(i);
    if (w) upstream.set(i.fp?.slice("check:".length) ?? "", w);
  }
  const due = open.filter((i) => triggers.includes(triggerOf(i)) && !where(i));
  const items = p.queued ? [] : due;
  const unworked = open
    .filter((i) => !triggers.includes(triggerOf(i)) || where(i))
    .map((i) => (where(i) ? { ...i, text: `${i.text}: it fails on ${where(i)}, so no round here can fix it` } : i));
  let awaits: Awaits | null = null;
  if (p.queued) awaits = { on: "merge-queue" };
  else if (!due.length && !unworked.length && reviews.length && reviews.every((w) => w.addressed && !w.bot))
    awaits = { on: "rereview", reviewers: reviews.map((w) => w.reviewer) };
  return { all, items, unworked, reviews, awaits, upstream };
}
