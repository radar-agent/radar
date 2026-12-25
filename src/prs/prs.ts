// Pull requests Radar looks after. Code, not an agent, watches them: each conductor tick runs syncPrs at most every
// prPollMs, which reads GitHub (one light request; batched full reads only for PRs that changed) and turns what it
// finds into tickets:
//   - Radar's own PRs and ones handed to it (`radar pr adopt`): one ticket per PR, stage pr-round, (re)queued with
//     a brief listing what needs work, of the kinds that start rounds on it (prShepherdOn, or the PR's own list).
//     Findings that survive two rounds go to the lead in one ask per PR, and on to the person if it's theirs.
//     Merged: the ticket waits on the base build of the merge commit (src/prs/closeout.ts). Closed: the ticket closes.
//   - PRs where the person's review is requested: a pr-review ticket per new head commit. The review is posted,
//     or kept as a draft for the person to post from their inbox (config postReviews).
// Workers act on GitHub only through `radar pr …`, which checks in code that the PR is their ticket's own.

import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type Actor, type Db, event, openDb } from "../data/db.ts";
import { lastSettingChange } from "../data/queries/conductor.ts";
import {
  alreadyDoneNoted,
  copyDatabase,
  lastRoundItems,
  lastRoundQueuedBy,
  lastSeq,
  lastSettled,
  lastWaiting,
  openStepBack,
  openTicketsInRepo,
  openTicketsWithBranch,
  parkedStepBacks,
  queuedForPr,
  roundsQueuedSince,
  ticketSummary,
  waitingNoted,
} from "../data/queries/prs.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import * as prItems from "../data/tables/pr-items.ts";
import * as prs from "../data/tables/prs.ts";
import * as tickets from "../data/tables/tickets.ts";
import { type Check, type Forge, ForgeError, fails, fingerprint, type PrRef, type PrSnap, prKey, StillRunning } from "../forge/forge.ts";
import { forgeRepo } from "../forge/hosts.ts";
import { attachMedia, mediaProblem } from "../forge/media.ts";
import { checkedSince, pushLeaks } from "../forge/outbound.ts";
import { createAsk, listAsks, withdrawAsk } from "../inbox/asks.ts";
import { agentEnv } from "../lib/agent-env.ts";
import { type Config, ConfigError, type ShepherdTrigger, shepherdTriggers } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { consoleLogger, type Logger } from "../lib/log.ts";
import { point } from "../lib/modules.ts";
import { redact } from "../lib/redact.ts";
import type { RunResult } from "../lib/run.ts";
import { run } from "../lib/run.ts";
import { agoPhrase, local, nowMs } from "../lib/time.ts";
import { AI_ATTRIBUTION } from "../policy/policy.ts";
import { slotAt, slotEnv } from "../pool/pool.ts";
import { findRepo, ignoresCheck, landing, listRepos, type Repo } from "../pool/repos.ts";
import { resolveEnv, stepEnv } from "../pool/steps.ts";
import { LOOP_RUNNERS, limitsFor, loopOwner, loopRuns } from "../tasks/loop.ts";
import { draftPath, readDraft } from "../tasks/pr-draft.ts";
import { STAGE, stageOf } from "../tasks/stages.ts";
import { noteFromRadar } from "../tasks/story-notes.ts";
import type { Ticket } from "../tasks/tickets.ts";
import {
  createTicket,
  getTicket,
  patchTicket,
  pushableBranch,
  runHeld,
  setStatus,
  waitsForWorker,
  wantWorker,
  working,
} from "../tasks/tickets.ts";
import { closeOutAll, closeOutPr, closeUnfollowedHandBack, followBaseBuilds } from "./closeout.ts";
import {
  type Actionable,
  type Awaits,
  actionable,
  beyondListed,
  type Clash,
  clip,
  conflicts,
  feedbackThreads,
  type Item,
  isBot,
  type Ledger,
  lastCounted,
  openThread,
  queueFailing,
  queueRejected,
  type Read,
  signedOff,
  triggerOf,
  triggersOf,
  verdicts,
} from "./findings.ts";
import { addGuidance, pendingGuidance, roundBrief } from "./guidance.ts";
import { rerequestAddressed } from "./rerequest.ts";
import { PrError, type ReviewDraft, reviewWithMedia, stageReview } from "./review-draft.ts";
import { roundsRun } from "./rounds.ts";
import { ledgerOf, needPowers, nodeOf, ownPr, type PrRow, type PrStatus, prStatus, rereadAfterWrite } from "./row.ts";
import { askToClose, closesAnswered, noteSuperseded, openCloseAsk, SUPERSEDED_BY } from "./superseded.ts";
import { requestUnreviewed } from "./unreviewed.ts";
import { failingUpstream } from "./upstream.ts";

export {
  type Actionable,
  type Awaits,
  actionable,
  type Item,
  isBot,
  lastCounted,
  type ReviewWait,
  triggerOf,
  triggersOf,
  workItems,
} from "./findings.ts";
export { PrError, postDraft, type ReviewDraft } from "./review-draft.ts";
export { needPowers, ownPr, type PrRow, type PrStatus, prStatus, rereadAfterWrite } from "./row.ts";

export const getPr = (db: Db, key: string): PrRow | null => prs.get(db, key) ?? null;
export const listPrs = (db: Db, o: { open?: boolean } = {}): PrRow[] =>
  prs.list(db, o.open ? { state: "OPEN" } : {}, {
    order: [
      ["kind", "asc"],
      ["number", "desc"],
    ],
  });
/** Whether Radar's new PRs start shepherded, and who (an actor) switched it to that and when; null when no change is
 *  recorded. */
export function shepherdDefault(db: Db, cfg: Pick<Config, "prShepherd">): { on: boolean; at: number | null; by: string | null } {
  const ch = lastSettingChange(db, "prShepherd");
  return { on: cfg.prShepherd !== "off", at: ch?.at ?? null, by: ch?.actor ?? null };
}

/** Who made a change, in words: the person, Radar, or the agent. */
const whoSet = (actor: string) =>
  / via lead$/.test(actor) || actor === "agent:lead" ? "Radar" : actor.startsWith("human:") ? "the person" : actor;

/** Radar's own open PRs that have something a round would fix but are only watched: nothing is spent on them. */
export const watchedNeedingWork = (db: Db): PrRow[] =>
  listPrs(db, { open: true }).filter((r) => r.kind === "ours" && !r.shepherd && (prStatus(r)?.items.length ?? 0) > 0);

/** While new PRs default to only watched: says so, since when and by whom, and what it leaves undone. Null while the
 *  default is to shepherd. */
export function shepherdOffNote(
  db: Db,
  cfg: Pick<Config, "prShepherd">,
): { text: string; idle: PrRow[]; at: number | null; by: string | null } | null {
  const d = shepherdDefault(db, cfg);
  if (d.on) return null;
  const idle = watchedNeedingWork(db);
  const since = d.at && d.by ? ` (switched off by ${whoSet(d.by)}, ${local(d.at, "date")})` : "";
  const what = idle.length
    ? `: ${idle.length} of Radar's PRs need work and get no rounds (${idle
        .slice(0, 5)
        .map((r) => r.key.replace(/^[^/]+\//, ""))
        .join(", ")}${idle.length > 5 ? ", …" : ""})`
    : "";
  return { text: `New PRs are only watched, not shepherded${since}${what}`, idle, at: d.at, by: d.by };
}

const ref = (r: { owner: string; name: string; number: number }): PrRef => ({ owner: r.owner, name: r.name, number: r.number });

/** What an approved PR with nothing failing waits on when the forge still won't merge it. */
export const BLOCKED_BY_HOST = "approved, but the git host blocks merging it: a required check hasn't reported, or a branch rule isn't met";

/** Whether the forge is still working out if a PR merges (GitHub resets every open PR to UNKNOWN after a push to the
 *  base), or didn't say: no news about the PR either way. */
const mergeUnknown = (p: PrSnap) => !p.mergeable || p.mergeable === "UNKNOWN";
/** Whether a finding (by its key) is read from mergeability, so an unknown one says nothing about it. */
const ofMergeability = (key: string) => /^(?:conflict|behind):/.test(key);

/** Whether a check can hold up the merge. Where the base requires some checks, only those do; where it requires none, or
 *  the forge doesn't say, every check does. */
const holdsMerge = (p: PrSnap) => {
  const requires = p.checks.some((c) => c.required);
  return (c: Check) => !requires || c.required === true;
};
/** Behind a base that must be up to date to merge (GitHub says BEHIND only where a branch rule requires it): no
 *  conflict, and no round unless its `behind` trigger is on. */
const behind = (p: Read) => !conflicts(p) && p.mergeState === "BEHIND";
/** A check that holds up the merge fails. GitHub's UNSTABLE says none of the required ones does, listed or not. */
const mergeFailing = (p: Read): boolean =>
  p.checks.some((c) => fails(c) && holdsMerge(p)(c)) ||
  (beyondListed(p) && !(p.mergeState === "UNSTABLE" && p.checks.some((c) => c.required)));
/** Mergeable, with every check that holds up the merge passed. */
const mergeGreen = (p: Read): boolean =>
  p.mergeable === "MERGEABLE" && !conflicts(p) && !mergeFailing(p) && !p.checks.some((c) => c.state === "pending" && holdsMerge(p)(c));

/** Whether the forge would merge it now: approved, no conflict, every required check passed, no branch rule in the
 *  way, and not just taken out of the merge queue on this head (the queue would only take it out again). An open review
 *  thread doesn't stop it, unless a branch rule says so. */
export const canMerge = (p: Read): boolean =>
  !p.isDraft && p.reviewDecision === "APPROVED" && mergeGreen(p) && p.mergeState !== "BLOCKED" && !behind(p) && !queueRejected(p);

/** Failing checks that don't hold up the merge, by name. */
export const optionalFailing = (p: PrSnap): string[] => p.checks.filter((c) => fails(c) && !holdsMerge(p)(c)).map((c) => c.name);

/** A list of names in words: "alice", "alice and bob", "alice, bob and carol". */
const names = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** What a PR with nothing to fix is waiting on, in a few words, and the named state when it waits only on people's
 *  re-review or on the merge queue (`awaits`). While mergeability is unknown, a PR that was settled on the same head
 *  (`before`) stays as it was. `a`: what's actionable on it (the reviewers who requested changes, and where each stands). */
function waitingOn(
  p: Read,
  before?: PrStatus | null,
  a?: Pick<Actionable, "reviews" | "awaits"> & { upstream?: Map<string, string> },
): { settled: boolean; waiting: string; awaits?: Awaits } {
  const pending = p.checks.some((c) => c.state === "pending");
  if (p.isDraft) return { settled: false, waiting: "a draft" };
  // The queue runs its own checks and merges it: nothing here may touch it.
  if (p.queued) return { settled: true, waiting: "in the merge queue", awaits: { on: "merge-queue" } };
  if (pending) return { settled: false, waiting: "checks still running" };
  // A removal reaches here only once it's out of rounds, as a failing check does below.
  const removed = queueRejected(p);
  if (removed)
    return {
      settled: true,
      waiting:
        removed.reason === "merge_conflict"
          ? `the merge queue took it out: it doesn't merge with ${p.baseRef} and what's ahead of it, left to you`
          : `the merge queue took it out: ${queueFailing(removed).join(", ") || "a check"} failed on the merge group, left to you`,
    };
  if (mergeUnknown(p) && before?.settled && before.snap.headSha === p.headSha)
    return { settled: true, waiting: before.waiting, ...(before.awaits ? { awaits: before.awaits } : {}) };
  // A conflict reaches here only once it's out of rounds, as a failing check does below.
  if (conflicts(p))
    return {
      settled: false,
      waiting: p.clashes?.length
        ? `conflicts with ${p.baseRef} where git sees none (${p.clashes.map((x) => x.text).join(" ")}): left to you`
        : `conflicts with ${p.baseRef}: needs a rebase, left to you`,
    };
  if (behind(p))
    return { settled: false, waiting: `behind ${p.baseRef}, which must be up to date to merge: update the branch, left to you` };
  if (p.mergeable !== "MERGEABLE") return { settled: false, waiting: "the git host is still working out mergeability" };
  // A failing check reaches here only once it's out of rounds (skipped, escalated, or of a kind not worked): the PR
  // isn't green, and says what's left.
  const failing = p.checks.filter(fails).map((c) => c.name);
  const upstream = failing.filter((n) => a?.upstream?.has(n));
  if (upstream.length && upstream.length === failing.length && !canMerge(p))
    return {
      settled: true,
      waiting: `failing ${upstream.join(", ")}, which fail${upstream.length === 1 ? "s" : ""} on ${a?.upstream?.get(upstream[0] as string)}: waiting on a fix there`,
    };
  if (failing.length && canMerge(p))
    return { settled: true, waiting: `approved and can merge: failing ${failing.join(", ")}, not required` };
  if (failing.length || beyondListed(p))
    return { settled: true, waiting: `failing ${failing.length ? failing.join(", ") : "a check past the first 100"}, left to you` };
  if (p.reviewDecision === "APPROVED" && p.mergeState === "BLOCKED") return { settled: false, waiting: BLOCKED_BY_HOST };
  if (p.reviewDecision === "APPROVED") return { settled: true, waiting: "approved and green: ready for you to merge" };
  const asked = a?.reviews ?? [];
  if (asked.length && asked.every((w) => w.addressed)) {
    // A bot re-reviews by itself on a push, so waiting on one isn't waiting on a person: never settled.
    const waiting = `changes addressed: waiting on ${names(asked.map((w) => (w.bot ? `${w.reviewer} (a bot)` : w.reviewer)))} to review again`;
    if (asked.some((w) => w.bot)) return { settled: false, waiting };
    return { settled: true, waiting, ...(a?.awaits?.on === "rereview" ? { awaits: a.awaits } : {}) };
  }
  if (asked.length || p.reviewDecision === "CHANGES_REQUESTED") return { settled: false, waiting: "changes requested" };
  return { settled: true, waiting: "green and mergeable: waiting for a review" };
}

/** Where a PR stands on its way to merging, for sorting PRs (the PRs page's tabs), checked in this order:
 *  - ready: the forge would merge it (canMerge), and no open feedback: it can go into the merge queue;
 *  - approved_blocked: approved, but a required check fails, it conflicts, it's behind a base it must be up to date
 *    with, the merge queue took it out on this head, or (nothing else open) the forge blocks it for a rule of its own;
 *  - feedback: changes requested, or an unresolved review thread (a bot's too) from someone with standing in the repo
 *    that its opener hasn't signed off (approved after it was answered);
 *  - needs_review: required checks passed, mergeable, nothing open, and no approval yet: it needs a reviewer;
 *  - other: the rest (failing or conflicting without an approval, a draft, checks still running, mergeability unknown). */
export const PR_STAGES = ["ready", "approved_blocked", "feedback", "needs_review", "other"] as const;
export type PrStage = (typeof PR_STAGES)[number];
/** Each stage in a few words, for the CLI and the lead's briefing. */
export const STAGE_WORDS: Record<PrStage, string> = {
  ready: "ready to merge",
  approved_blocked: "approved but blocked (required check, conflict, merge queue or branch rule)",
  feedback: "waiting on feedback (changes requested or open threads)",
  needs_review: "required checks passed, needing a reviewer",
  other: "not ready for review: failing without approval, a draft, or checks running",
};

export function prStage(p: Read): PrStage {
  if (p.isDraft) return "other";
  const green = mergeGreen(p);
  const feedback =
    p.reviewDecision === "CHANGES_REQUESTED" ||
    [...verdicts(p).values()].some((r) => r.state === "CHANGES_REQUESTED") ||
    feedbackThreads(p).length > 0;
  const approved = p.reviewDecision === "APPROVED";
  if (canMerge(p) && !feedback) return "ready";
  if (approved && (mergeFailing(p) || conflicts(p) || behind(p) || queueRejected(p))) return "approved_blocked";
  if (feedback) return "feedback";
  if (!green) return "other";
  return approved ? "approved_blocked" : "needs_review";
}

/** The states a PR is in by its latest read, as its work type declares them (src/prs/work-types.ts): merged or closed,
 *  else open with what holds it and where it stands. Several hold at once: a PR can conflict and have open threads.
 *  Findings set aside (skipped, escalated, already done) aren't threads or requested changes here. */
export function prStates(row: Pick<PrRow, "state" | "status">): string[] {
  if (row.state === "MERGED") return ["merged"];
  if (row.state === "CLOSED") return ["closed"];
  const s = prStatus(row as PrRow);
  if (!s) return ["open"];
  const p = s.snap as Read;
  const open = [...s.items, ...(s.unworked ?? [])];
  const out = ["open"];
  if (p.isDraft) out.push("draft");
  if (conflicts(p)) out.push("conflict");
  else if (behind(p)) out.push("behind");
  if (mergeFailing(p)) out.push("failing");
  if (optionalFailing(p).length) out.push("failing-optional");
  if (p.checks.some((c) => c.state === "pending")) out.push("checks-running");
  if (open.some((i) => i.kind === "thread")) out.push("threads");
  if (open.some((i) => i.kind === "review")) out.push("changes-requested");
  if (p.reviewDecision === "APPROVED") out.push("approved");
  if (canMerge(p)) out.push("can-merge");
  if (p.reviewDecision === "APPROVED" && p.mergeState === "BLOCKED" && mergeGreen(p)) out.push("blocked");
  const stage = prStage(p);
  if (stage !== "other") out.push(stage.replace("_", "-"));
  if (s.awaits?.on === "rereview") out.push("awaiting-rereview");
  if (s.awaits?.on === "merge-queue" || p.queued) out.push("merge-queue");
  if (queueRejected(p)) out.push("dequeued");
  if (s.settled) out.push("settled");
  return out;
}

function brief(p: PrSnap, items: Item[], round: number): string {
  return [
    `Round ${round} on ${p.url} ("${p.title}"): branch \`${p.headRef}\` into \`${p.baseRef}\`, head ${p.headSha.slice(0, 10)}.`,
    "",
    ...(items.length
      ? ["What needs doing now:", ...items.map((i) => `- [${i.key}] ${i.text}`)]
      : ["Radar's read finds nothing else to fix."]),
    "",
    "`radar pr show` has the full PR as Radar last read it (it doesn't call GitHub). Push with `radar pr push`, answer threads with `radar pr reply`, and use `radar pr skip <key> --why` for anything you've decided not to change.",
    `If this PR's change is already on \`${p.baseRef}\` (another PR or commit landed it), don't redo it: hand back with \`radar done --outcome already-done --handoff "superseded by <PR number or commit sha>: <your evidence>"\`.`,
  ].join("\n");
}

// ------------------------------------------------------------------------------------------------- the poll
export type PrCtx = { db: Db; home: Home; cfg: Config; log: Logger; gh: Forge; actor?: Actor; slugOf?: (r: Repo) => string | null };
export type SyncReport = {
  read: number;
  detailed: number;
  queued: string[];
  closed: string[];
  settled: string[];
  escalated: string[];
  reviews: string[];
  rate: { remaining: number; limit: number; resetAt: string } | null;
  error?: string;
};

const upsert = (
  db: Db,
  p: PrSnap,
  kind: "ours" | "review",
  repo: string,
  fp: string,
  shepherd: boolean,
  adoptedBy: string | null = null,
) => {
  const now = nowMs();
  prs.upsertRead(db, {
    key: prKey(p),
    owner: p.owner,
    name: p.name,
    number: p.number,
    kind,
    repo,
    node_id: p.id,
    title: p.title,
    url: p.url,
    head_ref: p.headRef,
    head_sha: p.headSha,
    base_ref: p.baseRef,
    state: p.state,
    adopted_by: adoptedBy,
    created_at: now,
    updated_at: now,
    shepherd: shepherd ? 1 : 0,
  });
  return { changed: getPr(db, prKey(p))?.fingerprint !== fp };
};

const handled = ledgerOf;

/** Radar's repos whose PRs live on a forge, each with its `owner/name` there. */
export const repoSlugs = (c: Pick<PrCtx, "db" | "cfg" | "slugOf">): { r: Repo; slug: string }[] =>
  listRepos(c.db)
    .map((r) => ({ r, slug: (c.slugOf ?? ((x: Repo) => forgeRepo(x, c.cfg)?.slug ?? null))(r) }))
    .filter((x): x is { r: Repo; slug: string } => !!x.slug);

/** Reads GitHub once (plus one batched full read for PRs that changed) and brings tickets in line with it. */
export function syncPrs(c: PrCtx): SyncReport {
  const actor = c.actor ?? "conductor";
  const report: SyncReport = { read: 0, detailed: 0, queued: [], closed: [], settled: [], escalated: [], reviews: [], rate: null };
  const repos = repoSlugs(c);
  const bySlug = new Map(repos.map((x) => [x.slug.toLowerCase(), x.r]));
  // PRs the person (or the lead) said to close: closed here, where the forge is, then closed out below.
  for (const { row, ask } of closesAnswered(c.db, (key) => getPr(c.db, key) ?? undefined)) {
    try {
      closePrNow(c, actor, row, `Closing: its change is already on ${row.base_ref ?? "its base"}, so there's nothing left to merge.`);
    } catch (e) {
      const why = (e as Error).message.slice(0, 500);
      c.log.warn("pr.close_failed", `${row.key}: ${why}`);
      event(c.db, actor, "pr_close_failed", row.ticket, { pr: row.key, ask, why });
    }
  }
  // What merged or closed PRs still hold open, and rounds that found nothing left to do: from the database alone, every
  // read.
  report.closed.push(...closeOutAll(c.db, actor));
  alreadyDoneSweep(c, actor);
  const open = listPrs(c.db, { open: true });
  if (!repos.length && !open.length) return report;
  const poll = c.gh.poll({ repos: repos.map((x) => x.slug), tracked: open.map(ref) });
  report.rate = { remaining: poll.rate.remaining, limit: poll.rate.limit, resetAt: poll.rate.resetAt };

  // Which PRs are Radar's to look after, and what kind. A PR Radar already has keeps its kind (adopting one makes it
  // Radar's to work on, dropping it makes it one to review): GitHub's lists decide only a PR Radar hasn't seen.
  const seen = new Map<string, { snap: PrSnap & { rollup?: string | null; moreChecks?: boolean }; kind: "ours" | "review"; repo: Repo }>();
  const kindOf = (p: PrSnap, fresh: "ours" | "review") => getPr(c.db, prKey(p))?.kind ?? fresh;
  for (const p of poll.ours) {
    const repo = bySlug.get(`${p.owner}/${p.name}`.toLowerCase());
    if (repo && p.headRef.startsWith(repo.branch_prefix) && (!p.headOwner || p.headOwner === p.owner))
      seen.set(prKey(p), { snap: p, kind: kindOf(p, "ours"), repo });
  }
  for (const p of poll.reviewRequests) {
    const repo = bySlug.get(`${p.owner}/${p.name}`.toLowerCase());
    if (repo && p.author !== poll.viewer && !seen.has(prKey(p))) seen.set(prKey(p), { snap: p, kind: kindOf(p, "review"), repo });
  }
  for (const [key, p] of poll.tracked) {
    const row = getPr(c.db, key);
    const repo = row?.repo ? listRepos(c.db).find((r) => r.name === row.repo) : undefined;
    if (row && repo && !seen.has(key)) seen.set(key, { snap: p, kind: row.kind, repo });
  }
  report.read = seen.size;
  // Mergeability for the open ones only, asked apart from the poll (it makes the poll slow enough to time out).
  const merge = c.gh.mergeability([...seen.values()].filter((s) => s.snap.state === "OPEN").map((s) => ref(s.snap)));
  for (const [key, s] of seen) Object.assign(s.snap, merge.get(key) ?? {});

  // Full reads only for what moved.
  const changed: PrRef[] = [];
  const clashes = new Map<string, Clash[]>();
  for (const [, s] of seen) {
    const fp = fingerprint(s.snap);
    // A new PR's switch: ours (opened or adopted) by prShepherd; one asking for your review by prReviews.
    const shepherd = s.kind === "review" ? c.cfg.prReviews !== "off" : c.cfg.prShepherd !== "off";
    // A stored read without mergeability is read again, once, in full.
    const stored = getPr(c.db, prKey(s.snap));
    const unmerged = !!stored && prStatus(stored)?.snap.mergeable === undefined;
    const again = !!stored && prStatus(stored)?.readAgain === true;
    // A clash comes from the base moving, which changes nothing the forge says about the PR: one found or gone is a
    // change too.
    const open = s.snap.state === "OPEN";
    if (open) clashes.set(prKey(s.snap), clashesOf(c, s.repo, s.snap));
    const clashed =
      open && !!stored && !sameClashes((prStatus(stored)?.snap as Read | undefined)?.clashes, clashes.get(prKey(s.snap)) ?? []);
    if ((upsert(c.db, s.snap, s.kind, s.repo.name, fp, shepherd).changed || unmerged || again || clashed) && open)
      changed.push(ref(s.snap));
    else if (s.snap.state !== "OPEN") prs.patch(c.db, prKey(s.snap), { fingerprint: fp });
  }
  const full = changed.length ? c.gh.details(changed) : [];
  report.detailed = full.length;

  for (const [key, s] of seen) {
    untieOtherKind(c.db, actor, key);
    const row = getPr(c.db, key) as PrRow;
    if (s.snap.state !== "OPEN") {
      const r = closeOutPr(c.db, actor, row);
      if ((r.announced || r.closed.length) && !report.closed.includes(key)) report.closed.push(key);
      continue;
    }
    // The full read carries no mergeability on GitHub: the one asked apart, above, goes with it.
    const read = full.find((f) => prKey(f) === key);
    const found = clashes.get(key) ?? [];
    const snap = read && leftRed({ ...read, ...merge.get(key), ...(found.length ? { clashes: found } : {}) }, s.repo);
    if (!snap) {
      // Unchanged since the last read: nothing to decide, but "read at" moves.
      prs.touchReadAt(c.db, key, nowMs());
      continue;
    }
    prs.patch(c.db, key, { fingerprint: fingerprint(s.snap) });
    if (s.kind === "review") reviewRound(c, actor, row, snap, s.repo, report);
    else shepherdRound(c, actor, row, snap, poll.viewer, s.repo, report);
  }
  // Whether each asks for the person's review now, from the forge's own list. Updated on every read, since a request
  // going away changes nothing else a full read would catch.
  const asked = new Set(poll.reviewRequests.map((p) => prKey(p)));
  for (const key of seen.keys()) {
    const row = getPr(c.db, key);
    const st = row && row.state === "OPEN" ? prStatus(row) : null;
    if (st && st.asked !== asked.has(key)) prs.patch(c.db, key, { status: JSON.stringify({ ...st, asked: asked.has(key) }) });
  }
  // Merged PRs waiting on the base build of their merge commit.
  followBaseBuilds(c, actor);
  // The development loop reads what was just read now: its rounds are queued in the read, and reported with it.
  const mark = lastSeq(c.db);
  for (const r of LOOP_RUNNERS.list())
    try {
      r.pass?.(c);
    } catch (e) {
      c.log.warn("loop_runner_failed", `${r.id}: ${(e as Error).message}`);
    }
  for (const pr of roundsQueuedSince(c.db, mark)) if (!report.queued.includes(pr)) report.queued.push(pr);
  return report;
}

/** Conflicts with its base the git host doesn't see, by a module's rule (the ordered module: a file added in a folder
 *  whose names must sort in order, that now sorts before one the base gained). Asked on every read of an open PR, so
 *  each answers from what it keeps, and fetches no more than it must; one that fails is logged and counts nothing. */
export type ClashRule = { by: string; find: (c: { db: Db; log: Logger; repo: Repo }, pr: PrSnap) => Clash[] };
export const PR_CLASHES = point<ClashRule>("pr-clashes");

function clashesOf(c: PrCtx, repo: Repo, pr: PrSnap): Clash[] {
  return PR_CLASHES.list().flatMap((r) => {
    try {
      return r.find({ db: c.db, log: c.log, repo }, pr);
    } catch (e) {
      c.log.warn("pr.clash_failed", `${r.by} on ${prKey(pr)}: ${(e as Error).message}`);
      return [];
    }
  });
}
const sameClashes = (a: Clash[] | undefined, b: Clash[]) =>
  JSON.stringify((a ?? []).map((x) => [x.key, x.text])) === JSON.stringify(b.map((x) => [x.key, x.text]));

/** The read with each failing check the person leaves red in its repo (ignore_checks) marked: it starts no round,
 *  step-back or ask, and a PR red only on such checks reads as green. */
function leftRed<T extends PrSnap>(snap: T, repo: Repo): T {
  if (!repo.ignore_checks?.length) return snap;
  return { ...snap, checks: snap.checks.map((x) => (x.state === "fail" && ignoresCheck(repo, x.name) ? { ...x, ignored: true } : x)) };
}

/** The PR a ticket's loop follows: the one tied to it, else the newest opened from its branch, tied to it now (its
 *  rounds are then the ticket's own, so one run follows the PR). Null when it has none, or another ticket has the PR. */
export function loopPr(db: Db, t: Pick<Ticket, "id" | "branch" | "repo">): PrRow | null {
  const own = prs.find(db, { ticket: t.id });
  if (own) return own;
  if (!t.branch || !t.repo) return null;
  const row = prs.find(db, { head_ref: t.branch, repo: t.repo, kind: "ours" }, { order: [["updated_at", "desc"]] });
  if (!row) return null;
  if (row.ticket) return row.ticket === t.id ? row : null;
  prs.patch(db, row.key, { ticket: t.id });
  event(db, "radar", "pr_ticket_tied", t.id, { pr: row.key, why: "its loop opened it and follows it" });
  return getPr(db, row.key) ?? null;
}

/** What a round's brief starts from: the ticket's own, once it works rounds. Before its first, its brief is the work it
 *  was filed for, which the PR now holds: not guidance for a round. */
const roundBriefOf = (t: Ticket): string => (stageOf(t) === STAGE.prRound ? t.brief : "");

/** The ticket that opened a PR works its rounds as rounds: on the PR's branch. */
function asRound(db: Db, t: Ticket, head: string) {
  if (stageOf(t) !== STAGE.prRound) tickets.patch(db, t.id, { stage: STAGE.prRound, role: null, branch: head, base: head });
}

/** A PR opened by a ticket whose loop a runner runs: tied to that ticket before anything is decided on it, so its
 *  rounds go to that ticket and its run. */
function tieToLoop(db: Db, row: PrRow): PrRow {
  if (row.ticket || row.kind !== "ours" || !row.head_ref || !row.repo) return row;
  const t = tickets.find(db, { branch: row.head_ref, repo: row.repo }, { order: [["created_at", "desc"]] });
  if (!t || !loopOwner(db, t.id)) return row;
  return loopPr(db, t) ?? row;
}

function shepherdRound(c: PrCtx, actor: Actor, read: PrRow, snap: Read, viewer: string, repo: Repo, report: SyncReport) {
  const row = tieToLoop(c.db, read);
  const done = handled(c.db, row.key);
  // The PR's ticket's development loop decides its step-backs and queues its rounds (its nodes call stepBackNow and
  // queueFollowerRound); its limits say what starts a round and when a finding goes to the lead. This read only says
  // what's there.
  const owned = row.shepherd && row.ticket ? loopOwner(c.db, row.ticket) !== null : false;
  const limits = limitsFor(c.db, row.ticket, "pr", { on: triggersOf(row, c.cfg) });
  const on = (limits.on.length ? limits.on : triggersOf(row, c.cfg)) as ShepherdTrigger[];
  // Findings of kinds that don't start rounds on this PR are shown, and nothing is spent on them.
  const a = actionable(snap, viewer, done, on, failingUpstream(c.db, row));
  const { unworked } = a;
  // While the forge works out mergeability again (after each push to the base), a rebase handed to a round still stands.
  const pending = new Set(prItems.pendingItems(c.db, row.key));
  const kept =
    mergeUnknown(snap) && !snap.queued
      ? (prStatus(row)?.items ?? []).filter((i) => ofMergeability(i.key) && i.key.endsWith(`:${snap.headSha}`) && pending.has(i.key))
      : [];
  const worked = [...a.items, ...kept.filter((i) => !a.items.some((x) => x.key === i.key))];
  const items: Item[] = [];
  if (!row.shepherd) {
    // Not followed: read and shown, nothing spent and nothing said. No round, no step-back, no ask, and no news to the
    // lead (not even that it's ready to merge).
    const open = [...worked, ...unworked];
    const { settled, waiting } = waitingOn(snap, prStatus(row), a);
    const status: PrStatus = {
      snap,
      items: open,
      settled: settled && !open.length,
      waiting: `not followed: ${open.length ? `${open.length} thing(s) to fix` : waiting}`,
      readAt: nowMs(),
      viewer,
    };
    prs.patch(c.db, row.key, { status: JSON.stringify(status) });
    return;
  }
  if (snap.changedFiles === 0) return emptyPr(c, actor, row, snap, a.all);
  withdrawCleared(c.db, actor, row.key, a.all, mergeUnknown(snap));
  resolveSignedOff(c, actor, row, snap, done);
  const t0 = row.ticket ? getTicket(c.db, row.ticket) : null;
  // Waiting on a decision: the person's on closing it (superseded, or nothing beyond its base), or the lead's on its
  // last round's case (already-done, propose). No round, step-back or escalation until it's made; new findings wait
  // for it too, and the next read after it decides on them.
  const closeAsk = openCloseAsk(c.db, row.key);
  const proposal = t0?.status === "review" && ["already-done", "propose"].includes(t0.outcome ?? "") ? t0 : null;
  if (closeAsk || proposal) {
    const status: PrStatus = {
      snap,
      items: worked,
      unworked,
      settled: false,
      waiting: closeAsk
        ? `waiting on you: close it? (${closeAsk})`
        : `waiting on the lead's decision on ${proposal?.id}'s ${proposal?.outcome}`,
      hold: closeAsk ? "the person decides whether to close it" : "the lead decides on its last round",
      readAt: nowMs(),
      viewer,
    };
    prs.patch(c.db, row.key, { status: JSON.stringify(status) });
    return;
  }
  // Two rounds didn't clear these: the lead decides (and passes them to the person when they're the person's call),
  // in one ask for the PR, instead of a third identical attempt. Not while a step-back on the PR is open: it decides
  // what happens to everything that isn't converging.
  const over: Item[] = [];
  const steppingBack = openStepBack(c.db, row.key) !== null;
  for (const i of worked) {
    if (!steppingBack && (done.get(i.key)?.rounds ?? 0) >= limits.escalateAfter) over.push(i);
    else items.push(i);
  }
  if (over.length) escalate(c, actor, row, snap, over, report);
  // Failing checks run again once on this commit before a round is spent on them (the watch's `rerun`): they wait for
  // that run instead.
  const { again, waits } = rerunFirst(c, actor, row, snap, items, limits.rerun);
  if (again.length || waits.length) items.splice(0, items.length, ...items.filter((i) => !again.includes(i) && !waits.includes(i)));
  const before = prStatus(row);
  const { settled, waiting, awaits } = waits.length
    ? { settled: false, waiting: `${waits.length} failing check(s) run again once the rest of their CI run ends`, awaits: undefined }
    : waitingOn(snap, before, a);
  // Not converging: no more rounds of the same; a read-only step back decides what to do instead. Only what a round
  // can act on counts: a PR waiting on a person's re-review or the merge queue has nothing here.
  // A label that holds it (stepBackSkip, e.g. blocked-upstream): it waits on something outside it, as on people; the
  // rounds run meanwhile never count toward a step-back once the label comes off.
  const held = (snap.labels ?? []).filter((l) => c.cfg.stepBackSkip.includes(l));
  noteHeld(c.db, actor, row, snap, held);
  const back = items.length ? openStepBack(c.db, row.key) : null;
  // A round the follower queued that no worker has run has nothing left to work on: back to the backlog.
  if (
    !items.length &&
    t0 &&
    waitsForWorker(t0) &&
    lastRoundQueuedBy(c.db, t0.id) === null &&
    prItems.pendingItems(c.db, row.key).length &&
    !pendingGuidance(c.db, row.key).length
  ) {
    prItems.unpendExcept(c.db, row.key, []);
    setStatus(c.db, actor, t0.id, "backlog", { reason: `${row.key} has nothing left for a round to work on` });
  }
  // Reviewers whose requested changes are all addressed are asked to look again, once nothing is left for a round.
  const rereview = rerequestAddressed(c, actor, row, snap, a, { act: !items.length && !back });
  // Checks failing upstream wait on a fix there (waitingOn says so); the rest are left to the person.
  const own = unworked.filter((i) => !(i.kind === "check" && a.upstream.has(i.fp?.slice("check:".length) ?? "")));
  const left = [...new Set(own.map((i) => triggerOf(i)))];
  const calm = settled && !items.length && !own.length;
  const status: PrStatus = {
    snap,
    items,
    unworked,
    settled: calm,
    waiting: back
      ? `stepping back (${back})`
      : items.length
        ? `${items.length} thing(s) to fix${loopRuns() ? "" : ": nothing runs the development loop, so no round starts (radar doctor)"}`
        : own.length
          ? `${own.length} thing(s) left to you: rounds here don't start on ${left.join(" or ")}`
          : waiting,
    readAt: nowMs(),
    decidedAfter: t0 ? t0.claim_epoch - (working(t0) ? 1 : 0) : 0,
    viewer,
    ...(calm && awaits ? { awaits } : {}),
    ...(rereview.length ? { rereview } : {}),
    // With no check left to finish, nothing else would bring the PR's next read.
    ...(waits.length && !snap.checks.some((x) => x.state === "pending") ? { readAgain: true } : {}),
  };
  prs.patch(c.db, row.key, { status: JSON.stringify(status) });
  if (back) return;
  if (!items.length) {
    if (status.settled) announceSettled(c, actor, row, before, snap, waiting, report);
    if (status.awaits) noteWaiting(c.db, actor, row, snap, status.awaits, a);
    return;
  }
  // A round queued that no worker has started works from the latest read: its brief and items follow each read, and
  // one parked in the backlog (shepherding switched off) is queued again.
  const unrun = (t0 && waitsForWorker(t0)) || (t0?.status === "backlog" && prItems.pendingItems(c.db, row.key).length > 0);
  if (owned && unrun) queueFollowerRound(c.db, actor, row, snap, items, repo, report);
  // A PR with no ticket whose loop runs: its ticket now, which the loop's runner takes up (src/flows/loop.ts).
  else if (!owned && loopRuns()) prTicket(c.db, actor, row, snap, repo, items);
}

/** Runs failing checks of the PR's head again once, before any round on them: those its git host says failed on its
 *  runner before the code ran (`infra`), or every one (`all`). Returns the items now running again (`again`), and those
 *  that can't yet because the rest of their CI run is still going (`waits`): a later read runs them again. Both empty
 *  when the host can't re-run them, or each already ran again on this commit. */
function rerunFirst(c: PrCtx, actor: Actor, row: PrRow, snap: PrSnap, items: Item[], mode: string): Record<"again" | "waits", Item[]> {
  const none = { again: [], waits: [] };
  if (mode === "none" || !snap.headSha) return none;
  const forge = c.gh.forRepo?.(row.owner, row.name) ?? c.gh;
  if (!forge.caps.rerunFailed) return none;
  const done = handled(c.db, row.key);
  const keyOf = (name: string) => `rerun:${snap.headSha}:${name}`;
  const picked = items.flatMap((i) => {
    const name = i.kind === "check" ? (i.fp?.slice("check:".length) ?? "") : "";
    const check = name ? snap.checks.find((x) => x.name === name && fails(x)) : undefined;
    if (!check || done.has(keyOf(name)) || done.has(`rerun:${snap.headSha}`)) return [];
    return mode === "all" || check.infra ? [{ i, check }] : [];
  });
  if (!picked.length) return none;
  let runs: string[];
  let going: Check[] = [];
  try {
    runs = forge.rerunFailed(
      ref(row),
      picked.map((x) => x.check),
    );
  } catch (e) {
    if (!(e instanceof StillRunning)) {
      c.log.warn("pr.rerun_failed", `couldn't run ${row.key}'s failed checks again: ${(e as Error).message}`);
      return none;
    }
    runs = e.reran;
    going = e.waiting;
  }
  const waits = picked.filter((x) => going.includes(x.check)).map((x) => x.i);
  const ran = picked.filter((x) => !going.includes(x.check));
  if (!runs.length || !ran.length) return { again: [], waits };
  for (const x of ran) dispose(c.db, row.key, keyOf(x.check.name), "fixed");
  event(c.db, actor, "pr_rerun", row.ticket, {
    pr: row.key,
    runs,
    checks: ran.map((x) => x.check.name),
    why: ran.map((x) => x.check.infra ?? "run again once before a round").join("; "),
  });
  return { again: ran.map((x) => x.i), waits };
}

/** Whether a round could be queued on the PR now: nothing works its branch. */
export function roundCanQueue(db: Db, row: PrRow, snap: PrSnap): boolean {
  const t = row.ticket ? getTicket(db, row.ticket) : null;
  if (t && working(t)) return false;
  return !tickets.workingBranch(db, row.repo ?? "", snap.headRef);
}

/** Queues the follower's round on `items` (the PR's latest read), unless one is already queued or running (it'll pick
 *  up the rest next time), on the PR's ticket or on any other working its branch. Returns the round's ticket, or null
 *  when one runs already. */
export function queueFollowerRound(
  db: Db,
  actor: Actor,
  row: PrRow,
  snap: PrSnap,
  items: Item[],
  repo: Repo,
  report?: Pick<SyncReport, "queued">,
): Ticket | null {
  const c = { db };
  let t = row.ticket ? getTicket(c.db, row.ticket) : adoptExisting(c.db, row, repo);
  if (t && working(t)) return null;
  if (tickets.workingBranch(c.db, repo.name, snap.headRef)) return null;
  const alreadyQueued = Boolean(t && waitsForWorker(t));
  const round = roundsRun(c.db, row.key) + 1;
  const text = brief(snap, items, round);
  if (!t) t = newPrTicket(c.db, actor, row, snap, repo, text, "todo");
  else {
    // The guidance waiting stays; the read is Radar's latest (src/prs/guidance.ts).
    const next = roundBrief(c.db, actor, { pr: row.key, ticket: t.id, current: roundBriefOf(t), read: text });
    if (next !== t.brief) patchTicket(c.db, actor, t.id, { brief: next });
    // A new round starts with no outcome: the last round's (a decided proposal's) isn't this one's.
    if (t.outcome) tickets.patch(c.db, t.id, { outcome: null });
    asRound(c.db, t, snap.headRef);
    // A ticket its run holds stays with it: the run's next work node asks for the worker.
    if (t.status !== "todo" && !runHeld(t)) setStatus(c.db, actor, t.id, "todo", { reason: `${row.key} needs another round` });
  }
  // Handed to the round, pending until a worker runs it: only then does it count (src/prs/rounds.ts).
  // Anything handed over earlier that's gone from the latest read (fixed, resolved) isn't part of this round.
  prItems.unpendExcept(
    c.db,
    row.key,
    items.map((i) => i.key),
  );
  for (const i of items) prItems.markPending(c.db, row.key, i.key, nowMs(), i.fp ?? null);
  if (!alreadyQueued) {
    event(c.db, actor, "pr_round_queued", t.id, { pr: row.key, round, items: items.map((i) => i.key) });
    report?.queued.push(row.key);
  }
  return getTicket(c.db, t.id);
}

/** The PR's own ticket, made now: rounds on its branch, tied to the PR. An older shepherd ticket for it that worked on
 *  a branch of its own is parked, and the new one pointed at it. */
function newPrTicket(db: Db, actor: Actor, row: PrRow, snap: PrSnap, repo: Repo, read: string, status: "todo" | "backlog"): Ticket {
  const older = supersede(db, actor, row, repo);
  if (older.length)
    addGuidance(
      db,
      actor,
      row.key,
      `Earlier work on this PR is on ${older.map((o) => `\`${o.branch}\` (${o.id})`).join(", ")}: check it (\`git log ${snap.headRef}..${older[0]?.branch}\`) for commits worth carrying over before redoing anything.`,
      { scope: false },
    );
  const t = createTicket(db, actor, {
    title: `PR #${snap.number}: ${clip(snap.title, 90)}`,
    repo: repo.name,
    stage: STAGE.prRound,
    base: snap.headRef,
    priority: 1,
    brief: roundBrief(db, actor, { pr: row.key, ticket: null, current: "", read }),
    labels: ["pr"],
    status,
  });
  tickets.patch(db, t.id, { branch: snap.headRef });
  prs.patch(db, row.key, { ticket: t.id });
  return getTicket(db, t.id) as Ticket;
}

/** The ticket of a followed PR that has work for a round and none yet: one in the backlog, tied to the PR, for the
 *  development loop's runner to take up (it decides on the round). An existing ticket about the PR is taken first. */
function prTicket(db: Db, actor: Actor, row: PrRow, snap: PrSnap, repo: Repo, items: Item[]): Ticket | null {
  if (row.ticket) return getTicket(db, row.ticket);
  const t =
    adoptExisting(db, row, repo) ?? newPrTicket(db, actor, row, snap, repo, brief(snap, items, roundsRun(db, row.key) + 1), "backlog");
  event(db, actor, "pr_ticket_made", t.id, { pr: row.key, why: "a followed PR with work for a round, and no ticket whose loop runs it" });
  return t;
}

/** Findings that survived two rounds, set aside and put to the lead in one ask: "try once more" (any guidance goes to
 *  the worker) gives every one of them one more round. Unanswered within askLeadMs, it goes on to the person. */
/** Withdraws the PR's open escalation asks none of whose findings is in its latest read (`items`): fixed, or the head
 *  moved on. A finding that survives two rounds again gets an ask of its own. */
function withdrawCleared(db: Db, actor: Actor, key: string, items: Item[], unknown: boolean) {
  const now = new Set(items.map((i) => i.key));
  const prefix = `pr-escalation:${key}|`;
  for (const a of listAsks(db, { status: "open" })) {
    const asked = a.context.filter((r) => r.startsWith(prefix)).map((r) => r.slice(prefix.length));
    if (asked.length && !asked.some((k) => now.has(k) || (unknown && ofMergeability(k))))
      withdrawAsk(db, actor, a.id, "the finding it asked about is gone from the PR (fixed, or a new head)");
  }
}

function escalate(c: PrCtx, actor: Actor, row: PrRow, snap: PrSnap, over: Item[], report: SyncReport) {
  for (const i of over) prItems.patch(c.db, { pr: row.key, item: i.key }, { disposition: "escalated", at: nowMs() });
  const what =
    over.length === 1
      ? `this after two rounds of fixes: ${clip((over[0] as Item).text, 300)}`
      : `${over.length} findings after two rounds of fixes: ${over.map((i) => `(${clip(i.text, 140)})`).join(" ")}`;
  const ask = createAsk(c.db, actor, {
    question: `${row.key} still has ${what} What should happen?`,
    why: "Radar stops after two attempts at the same finding rather than looping",
    options: [
      { choice: "Try once more (any guidance you add goes to the worker)", cost: "one more round" },
      { choice: "Leave it for me to handle", cost: "none", risk: "it stays open on the PR" },
    ],
    recommend: 1,
    context: [snap.url, ...over.map((i) => `pr-escalation:${row.key}|${i.key}`)],
    ticket: row.ticket ?? undefined,
    for: "lead",
  });
  event(c.db, actor, "pr_escalated", row.ticket, { pr: row.key, items: over.map((i) => i.key), ask: ask.id });
  for (const i of over) report.escalated.push(`${row.key} ${i.key}`);
}

/** A shepherded PR whose head has nothing beyond its base (its changes are already there): no round can change that,
 *  so none is queued (one the follower queued and no worker has run goes back to backlog), and the person is asked
 *  once per head whether to close it. */
function emptyPr(c: PrCtx, actor: Actor, row: PrRow, snap: PrSnap, items: Item[]) {
  const status: PrStatus = {
    snap,
    items,
    settled: false,
    waiting: `nothing beyond ${snap.baseRef}: its changes are already there (close it?)`,
    hold: "nothing beyond its base",
    readAt: nowMs(),
  };
  prs.patch(c.db, row.key, { status: JSON.stringify(status) });
  prItems.unpendExcept(c.db, row.key, []);
  const t = row.ticket ? getTicket(c.db, row.ticket) : null;
  if (t && waitsForWorker(t) && lastRoundQueuedBy(c.db, t.id) === null)
    setStatus(c.db, actor, t.id, "backlog", { reason: `${row.key} has nothing beyond ${snap.baseRef}: no round to run` });
  if (
    askToClose(c.db, actor, row, snap.headSha, {
      question: `${row.key} has nothing left beyond ${snap.baseRef}: its changes are already there. Close it?`,
      why: "Radar runs no rounds on a PR with no changes of its own",
    })
  )
    event(c.db, actor, "pr_empty", row.ticket, { pr: row.key, head: snap.headSha });
}

/** A round that ended `already-done` goes to the lead as a proposal (its ticket waits in review), and the findings it
 *  was handed are set aside (`already-done`): no follower round works on them again, even once the lead accepts the
 *  case; a new head or a new comment is a new finding. Rejecting the case puts them back (src/tasks/proposals.ts).
 *  A handoff that says `superseded by <PR or commit>` asks the person once whether to close the PR. Shepherding stays
 *  on throughout. */
function alreadyDoneSweep(c: PrCtx, actor: Actor): void {
  for (const row of listPrs(c.db, { open: true })) {
    if (!row.shepherd || row.kind !== "ours" || !row.ticket) continue;
    const t = getTicket(c.db, row.ticket);
    if (t?.status !== "review" || t.outcome !== "already-done" || alreadyDoneNoted(c.db, row.key, t.id)) continue;
    const items = lastRoundItems(c.db, t.id) ?? [];
    for (const i of items) dispose(c.db, row.key, i, "already-done", `${t.id}: ${clip(t.handoff || "already done", 200)}`);
    event(c.db, actor, "pr_already_done", t.id, { pr: row.key, head: row.head_sha ?? "", items });
    const by = SUPERSEDED_BY.exec(t.handoff ?? "");
    if (by) noteSuperseded(c.db, actor, row, { head: row.head_sha, how: "worker", by: by[1] ?? null, ticket: t.id });
  }
}

/** Tells the lead a settled PR has settled (`pr_settled`) when it wasn't settled on this head at the last read, and at
 *  most once per head and state of waiting: a PR that leaves and comes back to the same state on the same commit (a
 *  check re-run, mergeability worked out again) isn't news. */
function announceSettled(c: PrCtx, actor: Actor, row: PrRow, before: PrStatus | null, snap: PrSnap, waiting: string, report: SyncReport) {
  if (before?.settled && before.snap.headSha === snap.headSha) return;
  const last = lastSettled(c.db, row.key);
  if (last && last.head === snap.headSha && last.waiting === waiting) return;
  event(c.db, actor, "pr_settled", row.ticket, { pr: row.key, url: snap.url, waiting, head: snap.headSha });
  report.settled.push(row.key);
}

/** Records that the PR waits only on people's re-review or on the merge queue (`pr_waiting`), once per state: per set of
 *  reviews waited on, or per head in the queue. Rounds before it don't count toward a step-back (stepBackSince). */
function noteWaiting(db: Db, actor: Actor, row: PrRow, snap: PrSnap, awaits: Awaits, a: Pick<Actionable, "reviews">): void {
  const reviews = Object.fromEntries(a.reviews.map((w) => [w.reviewer, w.review.id]));
  const key =
    awaits.on === "merge-queue"
      ? `merge-queue:${snap.headSha}`
      : `rereview:${Object.entries(reviews)
          .sort()
          .map(([r, id]) => `${r}=${id}`)
          .join(",")}`;
  if (waitingNoted(db, row.key, key)) return;
  event(db, actor, "pr_waiting", row.ticket, {
    pr: row.key,
    on: awaits.on,
    key,
    head: snap.headSha,
    ...(awaits.on === "rereview" ? { reviews } : {}),
  });
}

/** Records that the PR waits on something outside it (`labels`, those it carries from stepBackSkip), once per head and
 *  per round run while it does, and the first read after the last comes off. The step-back window (stepBackSince)
 *  starts at the last of these, so no round queued or run while held counts toward a step-back. */
function noteHeld(db: Db, actor: Actor, row: PrRow, snap: PrSnap, labels: string[]): void {
  if (!labels.length) {
    const last = lastWaiting(db, row.key);
    if (last?.on === "label")
      event(db, actor, "pr_waiting", row.ticket, { pr: row.key, on: "label-off", key: `label-off:${last.seq}`, head: snap.headSha });
    return;
  }
  const key = `held:${[...labels].sort().join(",")}:${snap.headSha}:${roundsRun(db, row.key)}`;
  if (waitingNoted(db, row.key, key)) return;
  event(db, actor, "pr_waiting", row.ticket, { pr: row.key, on: "label", key, head: snap.headSha, labels });
}

/** Open shepherd tickets for this PR that are tied to another branch: back to backlog, with a note, so the PR's own
 * ticket is the only one working it. Returns them (their branches may hold work to carry over). */
function supersede(db: Db, actor: Actor, row: PrRow, repo: Repo): { id: string; branch: string }[] {
  const open = openTicketsWithBranch(db, repo.name);
  const hits = open.filter(
    (t) =>
      /shepherd|\bPR\b/i.test(t.title) &&
      t.branch !== row.head_ref &&
      [...t.title.matchAll(/#(\d+)\b/g)].some((m) => Number(m[1]) === row.number),
  );
  for (const h of hits) {
    const t = getTicket(db, h.id);
    patchTicket(db, actor, h.id, {
      handoff: [
        t?.handoff,
        `Superseded: Radar now follows ${row.key} on its own ticket, working on the PR's branch. Anything on ${h.branch} worth keeping gets carried over from there.`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    });
    if (h.status === "todo") setStatus(db, actor, h.id, "backlog", { reason: `superseded by ${row.key}'s own ticket` }); // one in review stays in the inbox, with the note
  }
  return hits.map((h) => ({ id: h.id, branch: h.branch }));
}

/** Lets go of a PR's ticket that does the other kind of work (a review of a PR Radar works on, a round on one it
 *  reviews), so the next decision files one that fits. The ticket itself is left as it is, for whoever is deciding on
 *  it; one still queued goes back to the backlog. */
function untieOtherKind(db: Db, actor: Actor, key: string) {
  const row = getPr(db, key);
  const t = row?.ticket ? getTicket(db, row.ticket) : null;
  if (!row || !t || (stageOf(t) === STAGE.prReview) === (row.kind === "review")) return;
  prs.patch(db, key, { ticket: null });
  if (t.status === "todo" || runHeld(t))
    setStatus(db, actor, t.id, "backlog", {
      reason: `${key} is ${row.kind === "review" ? "one Radar reviews" : "one Radar works on"} now`,
    });
  event(db, actor, "pr_ticket_untied", t.id, { pr: key, kind: row.kind, stage: stageOf(t) });
}

/** An open ticket already about this PR (filed by hand, or imported), so Radar doesn't file a second one. */
function adoptExisting(db: Db, row: PrRow, repo: Repo) {
  const open = openTicketsInRepo(db, repo.name);
  // Only a ticket that is about shepherding this PR (not one that merely mentions its number), and not one already
  // tied to some other branch.
  const hit = open.find(
    (t) => /shepherd|\bPR\b|pull request/i.test(t.title) && [...t.title.matchAll(/#(\d+)\b/g)].some((m) => Number(m[1]) === row.number),
  );
  if (!hit) return null;
  const t = getTicket(db, hit.id);
  if (!t || (t.branch && t.branch !== row.head_ref)) return null;
  tickets.patch(db, t.id, { stage: STAGE.prRound, role: null, branch: row.head_ref, base: row.head_ref });
  prs.patch(db, row.key, { ticket: t.id });
  return getTicket(db, t.id);
}

function reviewRound(c: PrCtx, actor: Actor, row: PrRow, snap: PrSnap, repo: Repo, report: SyncReport) {
  prs.patch(c.db, row.key, {
    status: JSON.stringify({
      snap,
      items: [],
      settled: false,
      waiting: row.shepherd ? "your review" : "your review (Radar isn't drafting it: shepherd off)",
      readAt: nowMs(),
    } satisfies PrStatus),
  });
  if (!row.shepherd) return;
  const key = `reviewed:${snap.headSha}`;
  if (handled(c.db, row.key).has(key)) return;
  let t = row.ticket ? getTicket(c.db, row.ticket) : null;
  if (t?.status === "in_progress" || t?.status === "todo") return;
  const text = `Review ${snap.url} ("${snap.title}") by ${snap.author}, at head ${snap.headSha.slice(0, 10)}: branch \`${snap.headRef}\` into \`${snap.baseRef}\`. Your review was requested. Read the change against its purpose, run what proves it, and write one review with \`radar pr review\`: what must change (with file and line), what's worth a look, and what's good. Don't commit.`;
  if (!t) {
    t = createTicket(c.db, actor, {
      title: `Review PR #${snap.number}: ${clip(snap.title, 80)}`,
      repo: repo.name,
      stage: STAGE.prReview,
      base: snap.headRef,
      priority: 1,
      brief: text,
      labels: ["pr", "review"],
      status: "todo",
    });
    prs.patch(c.db, row.key, { ticket: t.id });
  } else {
    patchTicket(c.db, actor, t.id, { brief: text });
    setStatus(c.db, actor, t.id, "todo", { reason: `${row.key} has new commits to review` });
  }
  // A review works on a throwaway branch of Radar's own, made from the PR's head, never a local branch with the
  // author's name: nothing it does can land on their branch, and it's deleted when the review is done.
  tickets.patch(c.db, t.id, { branch: `${repo.branch_prefix}review-${snap.number}`, base: snap.headRef });
  prItems.insertOnce(c.db, row.key, key, nowMs());
  report.reviews.push(row.key);
}

/** When the PR follower last read the git hosts, and why its latest try failed, if it did (then every PR shown is as old
 *  as `at`). */
export function lastPoll(db: Db): { at: number | null; failed: { at: number; why: string } | null } {
  const last = (status: string) => jobRuns.find(db, { job: "pr-poll", status }, { order: [["at", "desc"]] });
  const ok = last("ok");
  const bad = last("error");
  return { at: ok?.at ?? null, failed: bad && bad.at > (ok?.at ?? 0) ? { at: bad.at, why: bad.note ?? "" } : null };
}

/** After a read: requests the person's review on PRs nobody is reviewing (prUnreviewed). Apart from syncPrs, which a dry
 *  run drives against the real forge. */
export const askForReviews = (c: PrCtx): string[] =>
  requestUnreviewed(
    c,
    c.actor ?? "conductor",
    repoSlugs(c).map((x) => x.slug),
  );

/** Runs syncPrs on its own schedule from the conductor's loop, backing off when GitHub's budget runs low. */
export class PrWatcher {
  private next = 0;
  private readonly c: PrCtx;
  constructor(c: PrCtx) {
    this.c = c;
  }
  /** A webhook said a PR changed: read within a couple of seconds (several in a burst make one read), unless the
   *  budget is low (then the next read stays where the backoff put it). */
  soon(now = nowMs()): void {
    if (this.next - now > this.c.cfg.prPollMs) return;
    this.next = Math.min(this.next, now + 2000);
  }
  async tick(now = nowMs()): Promise<SyncReport | null> {
    if (this.c.cfg.prWatch === "off" || now < this.next) return null;
    this.next = now + this.c.cfg.prPollMs;
    try {
      const r = syncPrs(this.c);
      if (r.rate && r.rate.remaining < r.rate.limit * 0.1) {
        this.next = Math.max(this.next, Temporal.Instant.from(r.rate.resetAt).epochMilliseconds);
        this.c.log.warn("pr.rate_low", `GitHub budget low (${r.rate.remaining}/${r.rate.limit}); next read at ${local(this.next, "time")}`);
      } else askForReviews(this.c);
      jobRuns.insert(this.c.db, {
        job: "pr-poll",
        at: now,
        status: "ok",
        note: JSON.stringify({ read: r.read, detailed: r.detailed, rate: r.rate }),
      });
      if (r.queued.length || r.closed.length || r.settled.length || r.escalated.length || r.reviews.length)
        this.c.log.info(
          "pr.sync",
          `${r.read} PR(s): ${r.queued.length} queued for work, ${r.reviews.length} to review, ${r.settled.length} ready for you, ${r.closed.length} closed, ${r.escalated.length} escalated`,
        );
      return r;
    } catch (e) {
      const why = (e as Error).message;
      if (e instanceof ForgeError && /rate limit/i.test(why)) this.next = now + 15 * 60_000;
      jobRuns.insert(this.c.db, { job: "pr-poll", at: now, status: "error", note: why.slice(0, 500) });
      this.c.log.warn("pr.sync_failed", why);
      return null;
    }
  }
}

// ------------------------------------------------------------------------------------------------- acting on a PR
/** The PR a command may act on: a worker's own ticket's PR, or (for the person and the lead) one named with --pr. */
export function scopedPr(db: Db, o: { ticket?: string | null; pr?: string | null; actor: string }): PrRow {
  if (o.pr) {
    if (o.actor.startsWith("agent:worker-")) throw new PrError("a worker acts only on its own ticket's PR (drop --pr)");
    const row = getPr(db, o.pr);
    if (!row) throw new PrError(`Radar doesn't follow ${o.pr} (radar pr adopt ${o.pr})`);
    return row;
  }
  if (!o.ticket) throw new PrError("no ticket here: run this from a PR ticket's worker, or name the PR with --pr owner/repo#n");
  const branch = tickets.get(db, o.ticket)?.branch ?? null;
  const row =
    prs.find(db, { ticket: o.ticket }) ??
    (branch ? prs.find(db, { head_ref: branch, state: "OPEN" }, { order: [["updated_at", "desc"]] }) : undefined);
  if (!row) throw new PrError(`${o.ticket} has no PR (radar pr create opens one for its branch)`);
  const t = getTicket(db, o.ticket);
  if (!t || !working(t)) throw new PrError(`${o.ticket} isn't being worked on (it's ${t?.status}); nothing may act on its PR now`);
  if (row.state !== "OPEN") throw new PrError(`${row.key} is ${row.state.toLowerCase()}; nothing more goes to it`);
  return row;
}

/** A PR as the forge has it now, before a command acts on it: its state read live (one light request), so nothing acts
 *  on a PR that merged or closed since Radar's last read. One that's gone is recorded and closed out (as a read that saw
 *  it would), and refused. A read that fails leaves Radar's last read, and says so in the log. */
export function freshPr(c: { db: Db; gh: Forge; log?: Logger }, actor: Actor, row: PrRow): PrRow {
  if (row.state !== "OPEN") throw new PrError(`${row.key} is ${row.state.toLowerCase()}; nothing more goes to it`);
  let state: PrSnap["state"] | null;
  try {
    state = (c.gh.forRepo?.(row.owner, row.name) ?? c.gh).prState(ref(row));
  } catch (e) {
    c.log?.warn("pr.state_failed", `couldn't read ${row.key}'s state; acting on Radar's last read: ${(e as Error).message.slice(0, 300)}`);
    return row;
  }
  if (!state || state === "OPEN") return row;
  prs.patch(c.db, row.key, { state, updated_at: nowMs() });
  closeOutPr(c.db, actor, { ...row, state });
  const read = prStatus(row)?.readAt;
  throw new PrError(
    `${row.key} was ${state === "MERGED" ? "merged" : "closed"} (the git host says so now${read ? `; Radar's last full read, ${agoPhrase(read)}, had it open` : ""}): nothing more goes to it`,
  );
}

/** What a ticket's own work is counted past, as `git rev-list --not` arguments: everything on the remote, and its base
 *  branch as it stands here when there is one, so a local, unpushed trunk isn't counted as the ticket's work. */
export function settledRefs(cwd: string, remote: string, base: string): string[] {
  const local = run("git", ["-C", cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${base}^{commit}`], { timeoutMs: 60_000 }).ok;
  return [`--remotes=${remote}`, ...(local ? [`refs/heads/${base}`] : [])];
}

/** The branch a ticket's work actually sits on: where its first unpushed commit's parent is. Usually the ticket's base
 * (master), but a branch stacked on a trunk or on another open PR sits on that, and its PR must target it, or it
 * would carry the whole of the branch underneath. Null when everything is already pushed. */
export function stackBase(cwd: string, remote: string, branch: string, preferred: string): { base: string; unpushed: number } | null {
  const g = (...a: string[]) => run("git", ["-C", cwd, ...a], { timeoutMs: 60_000 });
  const settled = settledRefs(cwd, remote, preferred);
  const mine = g("rev-list", `refs/heads/${branch}`, "--not", ...settled)
    .stdout.trim()
    .split("\n")
    .filter(Boolean);
  if (!mine.length) return null;
  const parent = g("rev-parse", "--verify", "--quiet", `${mine.at(-1)}^`).stdout.trim();
  if (!parent || [`${remote}/${preferred}`, ...settled.slice(1)].some((ref) => g("merge-base", "--is-ancestor", parent, ref).ok))
    return { base: preferred, unpushed: mine.length };
  // The remote branch that holds the parent with the fewest commits past it: the one this work was cut from.
  const holders = g("branch", "-r", "--format=%(refname:short)", "--contains", parent)
    .stdout.trim()
    .split("\n")
    .filter((b) => b.startsWith(`${remote}/`) && !b.endsWith("/HEAD"));
  let best: { base: string; past: number } | null = null;
  for (const h of holders) {
    const past = Number(g("rev-list", "--count", `${parent}..${h}`).stdout.trim() || 0);
    if (!best || past < best.past) best = { base: h.slice(remote.length + 1), past };
  }
  return { base: best?.base ?? preferred, unpushed: mine.length };
}

/** Radar's own WIP commits (saved from a checkout on release) never reach GitHub: squash them into real commits first. */
function noWip(cwd: string, notOn: string, ref: string): void {
  const wip = run("git", ["-C", cwd, "log", "--format=%h %s", "--grep=^Radar-WIP: true", ref, "--not", notOn], {
    timeoutMs: 60_000,
  }).stdout.trim();
  if (wip)
    throw new PrError(
      `the branch has Radar's WIP commits, which never go to GitHub: fold them into real commits first (git rebase -i, or reset --soft and commit with a proper message)\n${wip}`,
    );
}

/** Work that lands locally (land: local on the ticket, its epic, its stream or the repo) is never pushed and opens no PR. */
function noPrLane(db: Db, repo: Repo, t: Ticket): void {
  const l = landing(db, repo, t);
  if (l.land === "local")
    throw new PrError(
      `${t.id} lands locally (${l.from}): it's never pushed and opens no PR. Hand back for review; \`radar land ${t.id}\` puts it on ${t.base ?? repo.base}. To open a PR after all: radar patch ticket ${t.id} --land pr`,
    );
}

/** Time for a repo's pre-push hook to type-check and test before Radar gives up on a push. */
export const PUSH_TIMEOUT_MS = 30 * 60_000;

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/** A hooks folder holding only a pre-push that runs the repo's own without GIT_DIR. Git hands a worktree's hooks
 *  GIT_DIR (the person's .git/worktrees/<slot>), so any git a hook runs, even in a temp repo, would write into the
 *  person's .git. The caller removes the folder (a fresh temp dir). */
function hookWithoutGitDir(hook: string, env: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "radar-hooks-"));
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const vars = Object.entries(env)
    .map(([k, v]) => `${k}=${q(v)}`)
    .join(" ");
  writeFileSync(join(dir, "pre-push"), `#!/bin/sh\nexec /usr/bin/env -i ${vars} ${q(hook)} "$@"\n`, { mode: 0o700 });
  return dir;
}

/** The pre-push hook a push from `cwd` would run, or null. core.hooksPath counts as the repo and the person set it
 *  (never Radar's own, src/lib/run.ts): set in the repo's own config, it must point inside the checkout (a tracked
 *  hooks folder, like .husky) or the repo's .git, since an agent could otherwise aim it at a script anywhere. */
function prePushHook(cwd: string): string | null {
  const common = run("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.trim();
  const set = run("git", ["-C", cwd, "config", "--show-scope", "--get-all", "core.hooksPath"])
    .stdout.split("\n")
    .map((l) => l.split("\t"))
    .filter(([scope, v]) => v && scope !== "command")
    .at(-1);
  if (!set) return common ? join(common, "hooks", "pre-push") : null;
  const [scope, value] = set as [string, string];
  const dir = value.startsWith("~/") ? join(homedir(), value.slice(2)) : resolve(cwd, value);
  const within = (d: string) => {
    const r = relative(d, dir);
    return r === "" || (!r.startsWith("..") && !isAbsolute(r));
  };
  if ((scope === "local" || scope === "worktree") && !within(cwd) && !(common && within(common)))
    throw new PrError(
      `the repo's git config sets core.hooksPath to ${dir}, outside the repo: Radar won't run hooks from there. If you set it, move the hooks into the repo (or set it in your global git config); if you didn't, an agent may have: \`git config --unset core.hooksPath\` in ${cwd}, and look at what's in ${dir}`,
    );
  return join(dir, "pre-push");
}

/** The repo's `env` templates resolved in a checkout, as its agent gets them (src/pool/steps.ts). */
function repoEnv(db: Db, repo: string, cwd: string, slotVars: Record<string, string>, pass?: string[]): Record<string, string> {
  const env = findRepo(db, repo)?.steps.env;
  if (!env || !Object.keys(env).length) return {};
  return resolveEnv(env, cwd, stepEnv(cwd, slotVars, pass), consoleLogger("push", "warn"));
}

/** A push described the way git describes it to its pre-push hook, worked out from this clone alone: the hook's
 *  arguments (the remote and its push URL), its stdin (`<local ref> <local sha> <remote ref> <remote sha>` per ref, the
 *  remote's side being a lease's own sha, else what this clone last fetched of it, else zeros for a new ref), and the
 *  push itself with each local side pinned to the commit the hook checked. Null for a push this can't describe (no
 *  refspec, a pattern, a delete, a short destination, or a flag that pushes more refs, like --tags or --all). */
function describePush(cwd: string, args: string[]): { argv: string[]; stdin: string; push: string[] } | null {
  const git = (...a: string[]) => run("git", ["-C", cwd, ...a]);
  const flags = args.filter((a) => a.startsWith("-"));
  const [remote, ...specs] = args.filter((a) => !a.startsWith("-"));
  if (!remote || !specs.length) return null;
  if (!flags.every((f) => /^(-f|--force|-q|--quiet|--atomic|--porcelain|--force-with-lease(=.*)?)$/.test(f))) return null;
  const leases = new Map(
    flags
      .map((f) => /^--force-with-lease=([^:]+):([0-9a-f]+)$/.exec(f))
      .filter((m) => m !== null)
      .map((m) => [m[1]?.startsWith("refs/") ? m[1] : `refs/heads/${m[1]}`, m[2] as string]),
  );
  const named = git("remote", "get-url", "--push", remote);
  const url = named.ok ? named.stdout.trim() : remote;
  const lines: string[] = [];
  const push: string[] = [];
  for (const spec of specs) {
    const force = spec.startsWith("+") ? "+" : "";
    const [src, dst, ...rest] = spec.slice(force.length).split(":");
    if (!src || !dst || rest.length || !dst.startsWith("refs/") || /\*/.test(spec)) return null;
    const sha = git("rev-parse", "--verify", "--quiet", src).stdout.trim();
    if (!sha) return null;
    const name =
      src === "HEAD" || src.startsWith("refs/") || /^[0-9a-f]{40,64}$/.test(src)
        ? src
        : git("rev-parse", "--symbolic-full-name", src).stdout.trim() || src;
    const tracked =
      named.ok && dst.startsWith("refs/heads/")
        ? git("rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${dst.slice("refs/heads/".length)}`).stdout.trim()
        : "";
    const theirs = leases.get(dst) ?? (tracked || "0".repeat(sha.length));
    lines.push(`${name} ${sha} ${dst} ${theirs}\n`);
    push.push(`${force}${sha}:${dst}`);
  }
  return { argv: [remote, url], stdin: lines.join(""), push: [...flags, "--no-verify", remote, ...push] };
}

const executable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export function forgePush(
  c: { db: Db; home?: Home; cfg?: { agentEnvPass?: string[] } },
  cwd: string,
  args: string[],
  what: string,
): RunResult {
  const slot = slotAt(c.db, cwd);
  const bin = join(cwd, "node_modules", ".bin");
  const fromSlot = slot ? slotEnv(slot, slot.ticket ?? "") : {};
  // git runs with Radar's environment and PATH (credentials to push; never a git or ssh from node_modules/.bin). The
  // repo's hook is code from the branch, so it gets what the checkout's agent gets (src/lib/agent-env.ts): its slot's
  // variables, the repo's own `env` (its test database's URL, say), and the checkout's tools first on PATH.
  const env = { ...process.env, ...fromSlot, GIT_TERMINAL_PROMPT: "0" };
  const fromRepo = slot ? repoEnv(c.db, slot.repo, cwd, fromSlot, c.cfg?.agentEnvPass) : {};
  const hookEnv = agentEnv("custom", { ...fromRepo, ...fromSlot, GIT_TERMINAL_PROMPT: "0" }, { pass: c.cfg?.agentEnvPass });
  if (existsSync(bin)) hookEnv.PATH = `${bin}${delimiter}${hookEnv.PATH ?? ""}`;
  const found = prePushHook(cwd);
  // Git skips a hook that isn't executable, and so does Radar.
  const hookPath = found && !args.includes("--no-verify") && executable(found) ? found : null;
  // Nothing internal goes out: a new branch named with one of Radar's ids, or new commits that mention one
  // (src/forge/outbound.ts). Checked before the repo's hook runs, so a refusal costs nothing.
  const [remote, ...specs] = args.filter((a) => !a.startsWith("-"));
  const leaks = remote
    ? pushLeaks(
        cwd,
        remote,
        specs.map((s) => ({ src: s.split(":")[0] || "HEAD", dst: s.split(":")[1] ?? s })),
        checkedSince(c.db),
      )
    : [];
  if (leaks.length)
    throw new PrError(
      `push of ${what} refused: Radar's internal ids in ${leaks.join("; ")}. Radar's ids stay inside Radar: rewrite those commit messages to refer to the issue or say what the change is (git commit --amend for the last one; for several, git reset --soft <the last commit without one> and commit again), then push again`,
    );
  // The hook runs before git opens a connection to the remote: run inside git push, a long hook (type-checks, tests)
  // leaves the connection idle until the host closes it. It runs as git would run it, in the checkout's top folder
  // with the remote's name and URL and the refs on stdin, and without GIT_DIR, so hook managers (husky, lefthook,
  // pre-commit) find the repo from where they run; then the push skips it. A push describePush can't describe has git
  // run the hook itself (hookWithoutGitDir), connection open.
  const plan = hookPath ? describePush(cwd, args) : null;
  if (hookPath && plan) {
    const top = run("git", ["-C", cwd, "rev-parse", "--show-toplevel"]).stdout.trim() || cwd;
    // Git sends a hook's stdout to its stderr: one stream, in the order the hook printed.
    const hook = run("/bin/sh", ["-c", 'exec "$0" "$@" 2>&1', hookPath, ...plan.argv], {
      cwd: top,
      env: hookEnv,
      input: plan.stdin,
      timeoutMs: PUSH_TIMEOUT_MS,
    });
    const said = `${hook.stdout}${hook.stderr}`;
    if (!hook.ok)
      pushFailed(c, cwd, what, `${hookPath} (pre-push, before git push ${args.join(" ")})`, said, {
        by: hook.status === null ? `timed out after ${PUSH_TIMEOUT_MS / 60_000} minutes` : "stopped by the repo's pre-push hook",
      });
    // The hook's time counts against the push's: the push gets what's left, and at least two minutes.
    const r = run("git", ["-C", cwd, "push", ...plan.push], { env, timeoutMs: Math.max(PUSH_TIMEOUT_MS - hook.ms, 2 * 60_000) });
    const out = { ...r, stderr: `${said}${r.stderr}`, ms: hook.ms + r.ms };
    if (r.ok) return out;
    pushFailed(c, cwd, what, `git push ${plan.push.join(" ")}`, `${out.stdout}\n${out.stderr}`, { timedOut: r.status === null });
  }
  const hooked = hookPath ? hookWithoutGitDir(hookPath, hookEnv) : null;
  let r: RunResult;
  try {
    r = run("git", ["-C", cwd, "-c", `core.hooksPath=${hooked ?? "/dev/null"}`, "push", ...args], { env, timeoutMs: PUSH_TIMEOUT_MS });
  } finally {
    if (hooked) rmSync(hooked, { recursive: true, force: true });
  }
  if (r.ok) return r;
  pushFailed(c, cwd, what, `git push ${args.join(" ")}`, `${r.stdout}\n${r.stderr}`, { timedOut: r.status === null, hooked: !!hookPath });
}

/** Throws the PrError for a push that failed: why (`by`, else read from what it printed), the end of the output, and
 *  all of it kept under logs/push. "stopped by the repo's pre-push hook" is what hookRound looks for. */
function pushFailed(
  c: { home?: Home },
  cwd: string,
  what: string,
  ran: string,
  printed: string,
  o: { by?: string; timedOut?: boolean; hooked?: boolean },
): never {
  const all = redact(printed.replace(ANSI, "")).trim();
  const by =
    o.by ??
    (o.timedOut
      ? `timed out after ${PUSH_TIMEOUT_MS / 60_000} minutes`
      : /\[(remote )?rejected\]|remote: /.test(all)
        ? "refused by the remote"
        : o.hooked
          ? "stopped by the repo's pre-push hook"
          : "failed");
  let file = "";
  if (c.home) {
    const dir = join(c.home.logs, "push");
    mkdirSync(dir, { recursive: true });
    file = join(dir, `${what.replace(/[^\w.-]+/g, "-")}-${nowMs()}.log`);
    writeFileSync(file, `${ran}\n(in ${cwd})\n\n${all}\n`);
  }
  const tail = all
    .split("\n")
    .filter((l) => l.trim())
    .slice(-30)
    .join("\n");
  const stale = /stale info/.test(all) ? "\n(someone pushed to the PR since Radar read it: fetch, rebase onto it, and push again)" : "";
  throw new PrError(`push of ${what} ${by}${file ? ` (everything it printed: ${file})` : ""}:\n${tail}${stale}`);
}

/** A PR opened onto another open PR's branch says so, with that PR's number, so the team reviews them in order
 *  (never by Radar's ticket ids, which stay inside Radar). */
export function stackedBody(db: Db, repo: string | null, base: string, body: string): string {
  const parent = prs.find(db, { repo, head_ref: base, state: "OPEN" }, { order: [["updated_at", "desc"]] });
  if (!parent || body.includes(`#${parent.number}`) || (parent.url && body.includes(parent.url))) return body;
  return `Stacked on #${parent.number}: review and merge that first.\n\n${body}`;
}

/** A pull request about to open for some tickets' work (a ticket's own, or a trunk's): its repo, its branch, the
 *  tickets whose work it carries, and the title and body it would open with. */
export type PrOpening = { db: Db; cfg: Config; repo: Repo; head: string; tickets: Ticket[]; title: string; body: string };

/** What modules make of a pull request before it opens (the trackers module: the issue's key in the title, the line
 *  that links it in the body). Each gets the title and body the one before it returned. One refuses the PR by throwing
 *  a PrError, which stops it before anything is pushed. */
export const PR_OPENING = point<(o: PrOpening) => { title: string; body: string }>("pr-opening");

/** The title and body a PR opens with, after every module's say (PR_OPENING). */
export function prOpening(o: PrOpening): { title: string; body: string } {
  let r = { title: o.title, body: o.body };
  for (const f of PR_OPENING.list()) r = f({ ...o, ...r });
  return r;
}

/** The commit `branch` is at on `remote` (one light request), or null when it isn't there or can't be read. */
export function remoteHead(cwd: string, remote: string, branch: string): string | null {
  const r = run("git", ["-C", cwd, "ls-remote", "--exit-code", remote, `refs/heads/${branch}`], { timeoutMs: 60_000 });
  return r.ok ? (r.stdout.trim().split(/\s/)[0] ?? null) || null : null;
}

/** Where a push runs: a checkout of the ticket's branch, borrowed only when a push is needed (src/pool/pool.ts
 *  withCheckout), so the repo's pre-push hook checks that branch's code with its packages. */
export type PushFrom = <T>(fn: (cwd: string) => T) => T;

/** Opens a pull request for a ticket's branch: checks there's committed work, pushes the branch, and opens the PR
 * (or finds the one already open for it). Radar then follows it like its other PRs. Never approves or merges. `cwd`
 * is where refs are read (any checkout of the repo, or its clone); the push runs there too, or in `pushFrom`'s checkout.
 * A branch already on its push remote at the same commit isn't pushed again: opening its PR needs no checkout. */
export function createPr(
  c: { db: Db; cfg: Config; gh: Forge; home?: Home; slugOf?: (r: Repo) => string | null },
  actor: Actor,
  o: {
    ticket: Ticket;
    repo: Repo;
    cwd: string;
    pushFrom?: PushFrom;
    title: string;
    body: string;
    draft: boolean;
    base?: string;
    mediaBase?: string;
  },
): { key: string; url: string; created: boolean } {
  needPowers(c.cfg, "push");
  noPrLane(c.db, o.repo, o.ticket);
  if (!o.ticket.branch) throw new PrError(`${o.ticket.id} has no branch of its own: a PR needs one`);
  if (!existsSync(o.cwd)) throw new PrError(`no checkout at ${o.cwd}`);
  const branch = pushableBranch(c.db, actor, o.ticket, o.cwd, o.repo.push_remote ?? o.repo.fetch_remote) ?? o.ticket.branch;
  const slug = (c.slugOf ?? ((x: Repo) => forgeRepo(x, c.cfg)?.slug ?? null))(o.repo);
  if (!slug)
    throw new PrError(
      `${o.repo.name}'s ${o.repo.fetch_remote} remote isn't on a git host Radar opens pull requests on (Forge, or a Forgejo or Gitea host you connected: radar forge add)`,
    );
  const [owner, name] = slug.split("/") as [string, string];
  if (!o.title.trim()) throw new PrError('a PR needs a title: --title "…"');
  if (!c.cfg.attribution && AI_ATTRIBUTION.test(`${o.title}\n${o.body}`))
    throw new PrError("no AI attribution in PRs (Radar's attribution setting is off): drop the Co-Authored-By / Generated-with line");
  const said = prOpening({ db: c.db, cfg: c.cfg, repo: o.repo, head: branch, tickets: [o.ticket], title: o.title.trim(), body: o.body });
  const title = said.title.trim();
  const mediaBase = o.mediaBase ?? process.cwd();
  const badMedia = mediaProblem(said.body, mediaBase);
  if (badMedia) throw new PrError(`the PR's body: ${badMedia}`);
  const git = (...args: string[]) => run("git", ["-C", o.cwd, ...args], { timeoutMs: 300_000 });
  const head = git("rev-parse", `refs/heads/${branch}`);
  if (!head.ok) throw new PrError(`no branch ${branch} in ${o.cwd}`);
  // A worker's own checkout (no pushFrom) is where its uncommitted work would be.
  if (!o.pushFrom && git("rev-parse", "--abbrev-ref", "HEAD").stdout.trim() === branch && git("status", "--porcelain").stdout.trim())
    throw new PrError("there are uncommitted changes: commit what belongs in the PR first");
  const gh = c.gh.repoForPr(owner, name, branch);
  git("fetch", "--quiet", o.repo.fetch_remote);
  const preferred = o.ticket.base ?? (o.repo.base || gh.defaultBranch);
  const base = o.base ?? stackBase(o.cwd, o.repo.fetch_remote, branch, preferred)?.base ?? preferred;
  const remote = o.repo.push_remote ?? o.repo.fetch_remote;
  const ahead = git("rev-list", "--count", `${o.repo.fetch_remote}/${base}..refs/heads/${branch}`);
  if (ahead.ok && ahead.stdout.trim() === "0") throw new PrError(`${branch} has no commits that ${base} doesn't: nothing to open a PR for`);
  noWip(o.cwd, `--remotes=${o.repo.fetch_remote}`, `refs/heads/${branch}`);
  if (remoteHead(o.cwd, remote, branch) !== head.stdout.trim()) {
    const push = (cwd: string) => forgePush(c, cwd, [remote, `refs/heads/${branch}:refs/heads/${branch}`], branch);
    if (o.pushFrom) o.pushFrom(push);
    else push(o.cwd);
  }
  const pr =
    gh.open ??
    c.gh.openPr({
      repositoryId: gh.id,
      base,
      head: branch,
      title,
      body: stackedBody(c.db, o.repo.name, base, attachMedia(c.gh, { owner, name }, said.body, mediaBase)),
      draft: o.draft,
    });
  const nodeId = "id" in pr ? (pr.id as string) : null;
  const ref = { owner, name, number: pr.number };
  // Finding a PR already open for the branch doesn't switch following back on: a stored off stays off.
  const known = getPr(c.db, prKey(ref));
  adoptPr(c.db, actor, ref, o.repo.name);
  if (known?.kind === "ours" && known.state === "OPEN" && !known.shepherd) prs.patch(c.db, prKey(ref), { shepherd: 0 });
  prs.recordOpened(c.db, prKey(ref), { head_ref: branch, head_sha: head.stdout.trim(), url: pr.url, title, node_id: nodeId });
  event(c.db, actor, "pr_created", o.ticket.id, { pr: prKey(ref), url: pr.url, branch, base, draft: o.draft, existing: Boolean(gh.open) });
  if (!gh.open) noteFromRadar(c.db, o.ticket.id, "pr", [`Pull request opened${o.draft ? " as a draft" : ""}: ${pr.url}`]);
  return { key: prKey(ref), url: pr.url, created: !gh.open };
}

/** Opens a ticket's PR from its draft, onto the branch it's stacked on. When that branch is another ticket's work not
 *  yet on GitHub, that ticket's PR opens first (and so on down the stack), so each PR shows only its own commits. */
export function openTicketPr(
  c: {
    db: Db;
    cfg: Config;
    gh: Forge;
    home: Home;
    slugOf?: (r: Repo) => string | null;
    checkout: <T>(ticketId: string, fn: (cwd: string) => T) => T;
  },
  actor: Actor,
  o: { ticket: Ticket; repo: Repo; cwd: string; pushFrom?: PushFrom; draft: boolean },
  depth = 0,
): { key: string; url: string; created: boolean; below: string[] } {
  noPrLane(c.db, o.repo, o.ticket);
  const d = readDraft(c.home, o.ticket.id);
  if (!d) throw new PrError(`${o.ticket.id} has no PR draft (${draftPath(c.home, o.ticket.id)})`);
  const below: string[] = [];
  const base = o.ticket.base;
  const g = (...a: string[]) => run("git", ["-C", o.repo.path, ...a], { timeoutMs: 60_000 });
  const onRemote = (b: string) => g("rev-parse", "--verify", "--quiet", `refs/remotes/${o.repo.fetch_remote}/${b}`).ok;
  if (base && g("rev-parse", "--verify", "--quiet", `refs/heads/${base}`).ok && !onRemote(base)) {
    const under = tickets.find(c.db, { branch: base, repo: o.repo.name }, { order: [["created_at", "desc"]] });
    const ut = under ? getTicket(c.db, under.id) : null;
    if (!ut)
      throw new PrError(
        `${o.ticket.id} is stacked on ${base}, which isn't on GitHub and isn't a Radar ticket's branch: push it or rebase onto ${o.repo.base || "the default branch"}`,
      );
    if (depth > 8) throw new PrError(`the stack under ${o.ticket.id} is more than eight deep`);
    // Read from the clone; pushed from a checkout of its own branch, so the repo's hooks check that ticket's code.
    const pushFrom: PushFrom = (fn) => c.checkout(ut.id, fn);
    const r = openTicketPr(c, actor, { ticket: ut, repo: o.repo, cwd: o.repo.path, pushFrom, draft: o.draft }, depth + 1);
    below.push(...r.below, r.url);
  }
  const r = createPr(c, actor, {
    ticket: o.ticket,
    repo: o.repo,
    cwd: o.cwd,
    ...(o.pushFrom ? { pushFrom: o.pushFrom } : {}),
    title: d.title,
    body: d.body,
    draft: o.draft,
    mediaBase: dirname(draftPath(c.home, o.ticket.id)),
    ...(base && onRemote(base) ? { base } : {}),
  });
  return { ...r, below };
}

/** Closes a PR without merging, saying why on it first. Only the person's setting allows it (prPowers push-reply). */
export function closePrNow(c: { db: Db; cfg: Config; gh: Forge }, actor: Actor, row: PrRow, why: string): void {
  ownPr(row);
  needPowers(c.cfg, "reply");
  if (!why.trim()) throw new PrError('say why on the PR: --why "…" (superseded by #n, no longer needed…)');
  c.gh.comment(nodeOf(row), why.trim());
  c.gh.closePr(nodeOf(row));
  prs.patch(c.db, row.key, { state: "CLOSED", updated_at: nowMs() });
  event(c.db, actor, "pr_closed_by_radar", row.ticket, { pr: row.key, why: why.trim().slice(0, 300) });
}

export function readyPrNow(c: { db: Db; cfg: Config; gh: Forge }, actor: Actor, row: PrRow): void {
  ownPr(row);
  needPowers(c.cfg, "push");
  c.gh.readyPr(nodeOf(row));
  event(c.db, actor, "pr_ready", row.ticket, { pr: row.key });
}

/** `base`: where the body's relative links to screenshots and recordings resolve (src/forge/media.ts). */
export function editPrNow(
  c: { db: Db; cfg: Config; gh: Forge },
  actor: Actor,
  row: PrRow,
  o: { title?: string; body?: string },
  base = process.cwd(),
): void {
  ownPr(row);
  needPowers(c.cfg, "reply");
  if (!c.cfg.attribution && AI_ATTRIBUTION.test(`${o.title ?? ""}\n${o.body ?? ""}`))
    throw new PrError("no AI attribution in PRs (Radar's attribution setting is off)");
  c.gh.editPr(nodeOf(row), o.body === undefined ? o : { ...o, body: attachMedia(c.gh, row, o.body, base) });
  if (o.title) prs.patch(c.db, row.key, { title: o.title });
  event(c.db, actor, "pr_edited", row.ticket, { pr: row.key, fields: Object.keys(o) });
}

/** The PR's head branch, pushed from the worker's checkout with a lease on the commit Radar last saw. */
export function pushPr(c: { db: Db; cfg: Config; home?: Home }, row: PrRow, cwd: string, repo: Repo): string {
  ownPr(row);
  needPowers(c.cfg, "push");
  if (!row.head_ref || !row.head_sha) throw new PrError(`${row.key}: Radar hasn't read its branch yet`);
  if (!existsSync(cwd)) throw new PrError(`no checkout at ${cwd}`);
  const remote = repo.push_remote ?? repo.fetch_remote;
  noWip(cwd, `--remotes=${repo.fetch_remote}`, "HEAD");
  forgePush(
    c,
    cwd,
    [`--force-with-lease=refs/heads/${row.head_ref}:${row.head_sha}`, remote, `HEAD:refs/heads/${row.head_ref}`],
    row.head_ref,
  );
  const sha = run("git", ["-C", cwd, "rev-parse", "HEAD"]).stdout.trim();
  prs.patch(c.db, row.key, { head_sha: sha });
  event(c.db, "radar", "pr_pushed", row.ticket, { pr: row.key, from: row.head_sha, to: sha, how: "rebased" });
  return sha;
}

/** New commits on top of the PR's branch, without rewriting it: refused unless the PR's head is already in what's
 *  pushed (anything else needs push-rebased). */
export function pushPrFastForward(c: { db: Db; cfg: Config; home?: Home }, actor: Actor, row: PrRow, cwd: string, repo: Repo): string {
  ownPr(row);
  needPowers(c.cfg, "push");
  if (!row.head_ref || !row.head_sha) throw new PrError(`${row.key}: Radar hasn't read its branch yet`);
  if (!existsSync(cwd)) throw new PrError(`no checkout at ${cwd}`);
  const remote = repo.push_remote ?? repo.fetch_remote;
  run("git", ["-C", cwd, "fetch", "--quiet", remote, `+refs/heads/${row.head_ref}:refs/remotes/${remote}/${row.head_ref}`], {
    timeoutMs: 300_000,
  });
  const theirs =
    run("git", ["-C", cwd, "rev-parse", "--verify", "-q", `refs/remotes/${remote}/${row.head_ref}`]).stdout.trim() || row.head_sha;
  if (!run("git", ["-C", cwd, "merge-base", "--is-ancestor", theirs, "HEAD"]).ok)
    throw new PrError(
      `${row.head_ref} on ${remote} has commits this checkout doesn't (or it was rebased here): a fast-forward can't push it. Rebase onto it, or radar pr push-rebased if the rewrite is meant`,
    );
  noWip(cwd, `--remotes=${repo.fetch_remote}`, "HEAD");
  const sha = run("git", ["-C", cwd, "rev-parse", "HEAD"]).stdout.trim();
  if (sha === theirs) return sha;
  forgePush(c, cwd, [remote, `HEAD:refs/heads/${row.head_ref}`], row.head_ref);
  prs.patch(c.db, row.key, { head_sha: sha });
  event(c.db, actor, "pr_pushed", row.ticket, { pr: row.key, from: theirs, to: sha, how: "fast-forward" });
  return sha;
}

const threadOf = (row: PrRow, id: string) => {
  const t = prStatus(row)?.snap.threads.find((x) => x.id === id);
  if (!t) throw new PrError(`${row.key} has no review thread ${id} (radar pr show lists them)`);
  return t;
};
export const dispose = (db: Db, pr: string, item: string, disposition: string, note?: string) =>
  prItems.dispose(db, pr, item, disposition, note ?? null, nowMs());

export function replyThread(
  c: { db: Db; cfg: Config; gh: Forge },
  actor: Actor,
  row: PrRow,
  threadId: string,
  body: string,
  base = process.cwd(),
): void {
  ownPr(row);
  needPowers(c.cfg, "reply");
  const t = threadOf(row, threadId);
  c.gh.reply(t.id, attachMedia(c.gh, row, body, base));
  rereadAfterWrite(c.db, row.key);
  dispose(c.db, row.key, `thread:${t.id}:${lastCounted(t)?.id}`, "replied");
  event(c.db, actor, "pr_replied", row.ticket, { pr: row.key, thread: t.id });
}

export function resolveThread(c: { db: Db; cfg: Config; gh: Forge }, actor: Actor, row: PrRow, threadId: string): void {
  ownPr(row);
  needPowers(c.cfg, "reply");
  const t = threadOf(row, threadId);
  const opener = t.comments[0]?.author ?? "";
  if (!isBot(opener) && actor.startsWith("agent:")) throw new PrError(`${opener}'s thread is a person's: reply, and let them resolve it`);
  c.gh.resolve(t.id);
  rereadAfterWrite(c.db, row.key);
  dispose(c.db, row.key, `thread:${t.id}:${lastCounted(t)?.id}`, "fixed");
  event(c.db, actor, "pr_resolved", row.ticket, { pr: row.key, thread: t.id });
}

/** Resolves the threads on one of Radar's own PRs that their openers signed off (approved after the answer), where
 *  Radar may reply on PRs: the reviewer's approval settles them, and a branch rule may require every thread resolved to
 *  merge. Once each: one the forge refuses is logged and left. */
function resolveSignedOff(c: PrCtx, actor: Actor, row: PrRow, snap: Read, done: Ledger): void {
  if (c.cfg.prPowers !== "push-reply") return;
  for (const t of snap.threads.filter((x) => openThread(x) && signedOff(snap, x))) {
    const key = `signed-off:${t.id}`;
    if (done.has(key)) continue;
    let why: string | null = null;
    try {
      c.gh.resolve(t.id);
    } catch (e) {
      why = (e as Error).message;
      c.log.warn("pr.resolve_failed", `${row.key} thread ${t.id}: ${why}`);
    }
    dispose(c.db, row.key, key, why ? "resolve-failed" : "resolved", why ?? `${t.comments[0]?.author} approved after it was answered`);
    if (!why) {
      rereadAfterWrite(c.db, row.key);
      event(c.db, actor, "pr_resolved", row.ticket, { pr: row.key, thread: t.id, why: "signed off" });
    }
  }
}

/** A comment on one of Radar's own PRs, its screenshots and recordings hosted on the repo. */
export function commentPr(c: { db: Db; cfg: Config; gh: Forge }, actor: Actor, row: PrRow, body: string, base = process.cwd()): void {
  ownPr(row);
  needPowers(c.cfg, "reply");
  if (!body.trim()) throw new PrError("say something: the comment is empty");
  c.gh.comment(nodeOf(row), attachMedia(c.gh, row, body, base));
  rereadAfterWrite(c.db, row.key);
  event(c.db, actor, "pr_commented", row.ticket, { pr: row.key });
}

/** Re-runs the failed CI on the PR's current head, once per head commit. */
export function rerunFailed(c: { db: Db; cfg: Config; gh: Forge }, actor: Actor, row: PrRow): string[] {
  ownPr(row);
  needPowers(c.cfg, "push");
  const snap = prStatus(row)?.snap;
  const key = `rerun:${snap?.headSha}`;
  if (handled(c.db, row.key).has(key)) throw new PrError("already re-ran this commit's failures once: if it fails again, it's real");
  const failed = (snap?.checks ?? []).filter(fails);
  // A failure past the checks the read lists shows only in the overall state: every failed run on the head is re-run.
  const beyond = !!snap && beyondListed(snap);
  if (!failed.length && !beyond) throw new PrError("no failed checks on this commit");
  const forge = c.gh.forRepo?.(row.owner, row.name) ?? c.gh;
  if (!forge.caps.rerunFailed) throw new PrError(`${forge.host} can't re-run CI from Radar: re-run it there, or push a fix`);
  const runs = forge.rerunFailed(ref(row), failed, beyond ? snap?.headSha : undefined);
  if (!runs.length) throw new PrError("no failed CI runs Radar can re-run on this commit (only GitHub Actions runs, on GitHub)");
  dispose(c.db, row.key, key, "fixed");
  event(c.db, actor, "pr_rerun", row.ticket, { pr: row.key, runs });
  return runs;
}

/** Adds or removes labels on one of Radar's own PRs: a label that starts CI (run-cypress) or marks it for a bot.
 *  Within the person's prPowers (push-reply), like a comment; someone else's PR is never labelled. */
export function labelPr(c: { db: Db; cfg: Config; gh: Forge }, actor: Actor, row: PrRow, o: { add: string[]; remove: string[] }): void {
  ownPr(row);
  needPowers(c.cfg, "reply");
  if (!o.add.length && !o.remove.length) throw new PrError("say which: --add <label> and/or --remove <label>");
  (c.gh.forRepo?.(row.owner, row.name) ?? c.gh).label(ref(row), o);
  event(c.db, actor, "pr_labelled", row.ticket, { pr: row.key, ...o });
}

/** A review of a PR the person was asked to review: posted (postReviews), or kept as a draft with an ask in the
 * person's inbox whose first option posts it. */
/** `base`: where the review's relative links to screenshots and recordings resolve. A draft keeps copies of them in
 *  Radar's home (the person may post it after the originals are gone); a posted review hosts them on the PR's repo. */
export function submitReview(
  c: { db: Db; cfg: Config; gh: Forge; home?: Home },
  actor: Actor,
  row: PrRow,
  given: ReviewDraft,
  base = process.cwd(),
): string {
  if (row.kind !== "review")
    throw new PrError(
      `${row.key} isn't a PR Radar reviews: Radar works on it (${row.adopted_by ? "adopted" : "its own"}), and doesn't review its own work.${row.adopted_by ? ` To have it reviewed like any PR asking for the person's review, hand it back: radar pr drop ${row.key}` : ""}`,
    );
  const sha = row.head_sha ?? "";
  // An approval is always the person's to give: Radar can recommend one, as a draft they post themselves.
  if (c.cfg.postReviews && given.event !== "APPROVE") {
    const url = c.gh.review(row.node_id as string, reviewWithMedia(c.gh, row, given, base));
    rereadAfterWrite(c.db, row.key);
    dispose(c.db, row.key, `reviewed:${sha}`, "fixed", url);
    event(c.db, actor, "pr_reviewed", row.ticket, { pr: row.key, url });
    return `posted: ${url}`;
  }
  const r = stageReview(given, base, join(c.home?.context ?? tmpdir(), "media"));
  dispose(c.db, row.key, `draft:${sha}`, "draft", JSON.stringify(r));
  const ask = createAsk(c.db, actor, {
    question: `Post Radar's review of ${row.key} (${row.title})? It ${r.event === "REQUEST_CHANGES" ? "requests changes" : r.event === "APPROVE" ? "approves the PR" : "comments"}, with ${r.comments.length} inline comment(s).`,
    why: r.event === "APPROVE" ? "an approval is yours to give: Radar recommends it, you post it" : "reviews go out under your GitHub name",
    options: [
      { choice: r.event === "APPROVE" ? "Approve it as written" : "Post it as written", cost: "posted under your name" },
      { choice: "Don't post it", cost: "none", risk: "the author keeps waiting on your review" },
    ],
    recommend: 0,
    // One draft ask per PR: a draft of a newer head replaces the older one's ask.
    context: [row.url, `review-draft:${row.key}|${sha}`],
    supersedes: `review-draft:${row.key}`,
    ticket: row.ticket ?? undefined,
  });
  event(c.db, actor, "pr_review_drafted", row.ticket, { pr: row.key, ask: ask.id });
  return `drafted: it's in the person's inbox as ${ask.id}; choosing "Post it as written" posts it`;
}

/** Hands Radar a PR that isn't on its own branch: from now on it's followed like Radar's own, and shepherded (rebased,
 * fixed, pushed) when it needs work. Taking over a PR Radar was reviewing moves it from review to shepherding: the
 * reviewer's ticket lets go (a queued review is cancelled), and the next read gives the PR a shepherd ticket that
 * works on the PR's own branch. */
export function adoptPr(db: Db, actor: Actor, p: { owner: string; name: string; number: number }, repoName: string): PrRow {
  const now = nowMs();
  const before = getPr(db, prKey(p));
  prs.upsertAdopted(db, {
    key: prKey(p),
    owner: p.owner,
    name: p.name,
    number: p.number,
    repo: repoName,
    adopted_by: actor,
    created_at: now,
    updated_at: now,
  });
  if (before?.kind === "review") {
    prs.patch(db, prKey(p), { ticket: null });
    const t = before.ticket ? getTicket(db, before.ticket) : null;
    if (t && (t.status === "todo" || t.status === "backlog" || runHeld(t)))
      setStatus(db, actor, t.id, "cancelled", { reason: `taken over: Radar shepherds ${prKey(p)} now` });
  }
  event(db, actor, "pr_adopted", null, { pr: prKey(p), from: before?.kind ?? null });
  return getPr(db, prKey(p)) as PrRow;
}

/** `radar pr drop`: Radar stops following the PR. One handed to it (adopted) goes back to being someone else's, so a
 *  request for the person's review on it is reviewed like any other: its queued round is cancelled, and the next read
 *  that finds it is a full one, with a ticket of its own. */
export function dropPr(db: Db, cfg: Pick<Config, "prReviews">, actor: Actor, key: string): void {
  const row = getPr(db, key);
  if (!row) return;
  const adopted = row.kind === "ours" && row.adopted_by !== null;
  prs.patch(db, key, {
    state: "DROPPED",
    ...(adopted
      ? { kind: "review" as const, adopted_by: null, ticket: null, fingerprint: null, shepherd: cfg.prReviews === "off" ? 0 : 1 }
      : {}),
  });
  const t = adopted && row.ticket ? getTicket(db, row.ticket) : null;
  if (t && (t.status === "todo" || t.status === "backlog" || runHeld(t)))
    setStatus(db, actor, t.id, "cancelled", { reason: `dropped: Radar no longer works on ${key}` });
  event(db, actor, "pr_dropped", row.ticket, { pr: key, adopted });
}

/** `radar pr sync --dry-run`: every decision made for real against a throwaway copy of the database, so nothing is filed
 *  or changed and the real one is never locked while GitHub answers. Returns what the sync did there, and each open PR
 *  as it left it, with its ticket. */
export function dryRunSync(c: PrCtx): {
  report: SyncReport;
  prs: { row: PrRow; ticket: { id: string; title: string; status: string } | undefined }[];
} {
  const scratch = join(mkdtempSync(join(tmpdir(), "radar-dry-")), "radar.db");
  copyDatabase(c.db, scratch);
  const db = openDb(scratch);
  try {
    const report = syncPrs({ ...c, db });
    const prs = listPrs(db, { open: true }).map((row) => ({
      row,
      ticket: row.ticket ? ticketSummary(db, row.ticket) : undefined,
    }));
    return { report, prs };
  } finally {
    db.close();
    rmSync(dirname(scratch), { recursive: true, force: true });
  }
}

/** `radar pr round`: the lead (or the person) queues a round with a brief of its own: a fixed scope after a step-back,
 * a rebase of a PR with no ticket yet. It files or reuses the PR's own ticket, on the PR's branch. The brief is
 * recorded as the PR's round guidance (src/prs/guidance.ts), ahead of Radar's read, until a model's round uses it. */
export function queueRound(db: Db, actor: Actor, given: PrRow, text: string): Ticket {
  const row = tieToLoop(db, given);
  if (row.kind === "review") throw new PrError(`Radar reviews ${row.key}; it doesn't work on it (radar pr takeover ${row.key} first)`);
  if (row.state !== "OPEN") throw new PrError(`${row.key} is ${row.state.toLowerCase()}`);
  const snap = prStatus(row)?.snap;
  const head = snap?.headRef ?? row.head_ref;
  if (!head || !row.repo) throw new PrError(`Radar hasn't read ${row.key} yet (radar pr sync), so it doesn't know its branch`);
  const busy = tickets.workingBranch(db, row.repo, head);
  if (busy) throw new PrError(`${busy} is working ${row.key}'s branch right now; queue the round when it hands back`);
  let t = row.ticket ? getTicket(db, row.ticket) : null;
  const items = prStatus(row)?.items ?? [];
  const round = roundsRun(db, row.key) + 1;
  const read = snap ? brief(snap, items, round) : null;
  const add = { text, by: actor };
  if (!t || t.status === "cancelled") {
    t = createTicket(db, actor, {
      title: `PR #${row.number}: ${clip(snap?.title ?? row.title, 90)}`,
      repo: row.repo,
      stage: STAGE.prRound,
      base: head,
      priority: 1,
      brief: roundBrief(db, actor, { pr: row.key, ticket: null, current: "", read, add }),
      labels: ["pr"],
      status: "todo",
    });
    tickets.patch(db, t.id, { branch: head });
    prs.patch(db, row.key, { ticket: t.id });
  } else {
    const current = roundBriefOf(t);
    asRound(db, t, head);
    patchTicket(db, actor, t.id, { brief: roundBrief(db, actor, { pr: row.key, ticket: t.id, current, read, add }) });
    if (runHeld(t)) wantWorker(db, actor, t.id, `${actor} queued a round on ${row.key}`);
    else if (t.status !== "todo") setStatus(db, actor, t.id, "todo", { reason: `${actor} queued a round on ${row.key}` });
  }
  for (const i of items) prItems.markPendingKeepFingerprint(db, row.key, i.key, nowMs(), i.fp ?? null);
  event(db, actor, "pr_round_queued", t.id, { pr: row.key, round, items: items.map((i) => i.key), by: actor });
  return getTicket(db, t.id) as Ticket;
}

/** Switches shepherding on or off for the given PRs (keys), or every open PR Radar follows (`all`). Off: a round or a
 *  review queued but not started goes back to the backlog (one already running finishes, and its ticket closes when it
 *  hands back); a ticket whose work is handed back closes; nothing new is queued, and no step-back or escalation is
 *  filed. On: the next read decides afresh, as if the PR had just changed. A round the lead queues by hand (`radar pr
 *  round`) still runs either way. Returns the PRs that changed, and the tickets parked or closed. */
export function setShepherd(
  db: Db,
  actor: Actor,
  on: boolean,
  which: { keys?: string[]; all?: boolean; repo?: string },
): { changed: string[]; parked: string[] } {
  const rows = which.all
    ? listPrs(db, { open: true }).filter((r) => !which.repo || r.repo === which.repo)
    : (which.keys ?? []).map((k) => {
        const r = getPr(db, k);
        if (!r) throw new PrError(`Radar doesn't follow ${k} (radar pr list)`);
        return r;
      });
  const changed: string[] = [];
  const parked: string[] = [];
  for (const r of rows) {
    if (Boolean(r.shepherd) === on) continue;
    prs.patch(db, r.key, { shepherd: on ? 1 : 0, ...(on ? { fingerprint: null } : {}), updated_at: nowMs() });
    if (!on) {
      // Its queued round or review, and any step-back waiting to run on it.
      const waiting = queuedForPr(db, r.ticket ?? "", r.key);
      for (const { id } of waiting) {
        setStatus(db, actor, id, "backlog", { reason: `shepherding ${r.key} is off` });
        parked.push(id);
      }
      // A parked review is drafted again when it's switched back on.
      if (r.kind === "review" && r.head_sha) prItems.remove(db, { pr: r.key, item: `reviewed:${r.head_sha}` });
      // Its ticket's work already handed back: nothing more follows it.
      if (r.ticket && closeUnfollowedHandBack(db, actor, r.ticket)) parked.push(r.ticket);
      // Nobody follows it now, so no finding on it waits on a decision.
      for (const a of listAsks(db, { status: "open" }).filter((x) => x.context.some((ref) => ref.startsWith(`pr-escalation:${r.key}|`))))
        withdrawAsk(db, actor, a.id, `shepherding ${r.key} is off`);
    } else {
      // A step-back parked when it was switched off runs again; its round or review is queued by the next read.
      const back = parkedStepBacks(db, r.key);
      for (const { id } of back) setStatus(db, actor, id, "todo", { reason: `shepherding ${r.key} is on again` });
    }
    event(db, actor, "pr_shepherd", r.ticket, { pr: r.key, on });
    changed.push(r.key);
  }
  return { changed, parked };
}

/** Sets what starts a round on the given PRs (keys), or on every open PR Radar follows (`all`): some of reviews,
 *  checks, conflicts, or null to follow the prShepherdOn setting. The next read decides afresh. Returns the PRs that
 *  changed. */
export function setShepherdOn(
  db: Db,
  actor: Actor,
  on: string[] | null,
  which: { keys?: string[]; all?: boolean; repo?: string },
): { changed: string[] } {
  let list: ShepherdTrigger[] | null = null;
  try {
    list = on ? shepherdTriggers(on, "what starts a round") : null;
  } catch (e) {
    if (e instanceof ConfigError) throw new PrError(e.message);
    throw e;
  }
  const rows = which.all
    ? listPrs(db, { open: true }).filter((r) => !which.repo || r.repo === which.repo)
    : (which.keys ?? []).map((k) => {
        const r = getPr(db, k);
        if (!r) throw new PrError(`Radar doesn't follow ${k} (radar pr list)`);
        return r;
      });
  const value = list ? JSON.stringify(list) : null;
  const changed: string[] = [];
  for (const r of rows) {
    if (r.shepherd_on === value) continue;
    prs.patch(db, r.key, { shepherd_on: value, fingerprint: null, updated_at: nowMs() });
    event(db, actor, "pr_shepherd_on", r.ticket, { pr: r.key, on: list });
    changed.push(r.key);
  }
  return { changed };
}
