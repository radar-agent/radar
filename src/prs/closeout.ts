// A PR's end: when it merges or closes, everything Radar holds open for it closes too (its own ticket, its step-backs
// and reviews, the tickets working its branch, the asks about it), and follow-ups stay. A shepherded PR that merged
// isn't finished until the base build of its merge commit is: its own ticket waits in review until that build is
// green (done) or red (to the lead), read by `followBaseBuilds`. And before a worker starts on work tied to a PR, the
// PR is read once to see it's still open: work on a merged or closed PR goes to the lead.
//
// The close-out is idempotent and reads only the database, so the follower runs it for every merged or closed PR on
// every read, whatever path brought the PR there (a read that saw it close, one that failed half-way, `radar pr close`).

import { type Actor, type Db, event } from "../data/db.ts";
import {
  awaitingBaseBuild,
  baseRedNoted,
  closedPrKeys,
  goneBeforeStartNoted,
  lastPoll,
  openAsksAboutPr,
  openTiedTickets,
  prClosedNoted,
  prWithHead,
  type TiedTicket,
} from "../data/queries/prs.ts";
import * as prItems from "../data/tables/pr-items.ts";
import * as prs from "../data/tables/prs.ts";
import * as tickets from "../data/tables/tickets.ts";
import { type Forge, fails, type MergeBuild, type PrSnap, prKey, StillRunning } from "../forge/forge.ts";
import { withdrawAsk } from "../inbox/asks.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { findRepo, ignoresCheck } from "../pool/repos.ts";
import { STAGE, stageOf } from "../tasks/stages.ts";
import { noteFromRadar } from "../tasks/story-notes.ts";
import { createTicket, getTicket, runHeld, setStatus, type Ticket, UNDECIDED, working } from "../tasks/tickets.ts";

type PrRow = prs.PrRow;

const ended = (state: string) => state === "MERGED" || state === "CLOSED";

/** How long a merged PR waits for the base build of its merge commit to pass or fail (no checks reported, or still
 *  running) before its ticket closes anyway, saying the build never settled. */
export const BASE_BUILD_WAIT_MS = 24 * 3_600_000;

/** The base build of a merged PR's merge commit, as last read. `waiting`: no result yet (since `since`, when Radar saw
 *  it merged); `green`: every check passed; `red`: one failed (`failing`); `unsettled`: nothing passed or failed
 *  within BASE_BUILD_WAIT_MS. */
export type BaseBuild = {
  result: "waiting" | "green" | "red" | "unsettled";
  sha: string | null;
  failing: string[];
  since: number;
  at: number;
  /** The run again of checks that failed on the runner, not the code (`Check.infra`): once per merge commit. */
  rerun?: { sha: string; checks: string[]; at: number };
};
export const baseBuildOf = (row: Pick<PrRow, "base_build">): BaseBuild | null =>
  row.base_build ? (JSON.parse(row.base_build) as BaseBuild) : null;
/** Whether a merged PR still waits on the base build of its merge commit. */
export const waitsOnBaseBuild = (row: Pick<PrRow, "state" | "base_build">): boolean =>
  row.state === "MERGED" && baseBuildOf(row)?.result === "waiting";
const verb = (state: string) => (state === "MERGED" ? "merged" : "closed");

/** Radar's branch for reviewing a PR (src/prs/prs.ts reviewRound). */
const reviewBranch = (db: Db, row: PrRow): string | null => {
  const repo = row.repo ? findRepo(db, row.repo) : null;
  return repo ? `${repo.branch_prefix}review-${row.number}` : null;
};

/** What a merged or closed PR still holds open: tickets tied to it (follow-ups left out) and asks about it. A ticket
 *  in progress is in the list: its run finishes, and the next close-out closes it. */
export function leftovers(db: Db, row: PrRow): { tickets: TiedTicket[]; asks: string[] } {
  const waiting = waitsOnBaseBuild(row);
  const tied = openTiedTickets(db, {
    key: row.key,
    own: row.ticket,
    repo: row.repo,
    head: row.head_ref,
    reviewBranch: reviewBranch(db, row),
  }).filter((t) => !(waiting && t.id === row.ticket));
  const asks = openAsksAboutPr(
    db,
    row.key,
    tied.map((t) => t.id),
  ).map((a) => a.id);
  return { tickets: tied, asks };
}

export type CloseOut = { closed: string[]; withdrawn: string[]; announced: boolean };

/** Closes what a merged or closed PR leaves open. The work that is the PR (its own ticket, tickets on its head branch)
 *  is done when it merged; the rest (step-backs, reviews, anything on a closed PR) is cancelled, saying why. A ticket
 *  in progress is left to finish. `pr_closed` is recorded once per head; a PR Radar doesn't follow (shepherding off)
 *  records it as not followed, so it isn't news. */
export function closeOutPr(db: Db, actor: Actor, pr: PrRow): CloseOut {
  const out: CloseOut = { closed: [], withdrawn: [], announced: false };
  if (!ended(pr.state)) return out;
  let row = pr;
  // A shepherded PR seen merged for the first time waits on its base build; its own ticket stays open meanwhile, and
  // a round queued on it never starts (it waits in backlog for the build's result).
  if (row.state === "MERGED" && row.kind === "ours" && row.shepherd && !row.base_build && !prClosedNoted(db, row.key, row.head_sha)) {
    const now = nowMs();
    const build: BaseBuild = { result: "waiting", sha: null, failing: [], since: now, at: now };
    prs.patch(db, row.key, { base_build: JSON.stringify(build) });
    row = { ...row, base_build: JSON.stringify(build) };
  }
  if (waitsOnBaseBuild(row) && row.ticket) {
    const own = getTicket(db, row.ticket);
    if (own && (own.status === "todo" || runHeld(own)) && !goneBeforeStartNoted(db, own.id, row.key) && !baseRedNoted(db, own.id, row.key))
      setStatus(db, actor, own.id, "backlog", { reason: `${row.key} was merged: waiting on the base build of its merge commit` });
  }
  const why = `${row.key} was ${verb(row.state)}`;
  const left = leftovers(db, row);
  // One ticket that can't close (a parent with open children) never stops the rest, or the read.
  const attempt = (fn: () => unknown) => {
    try {
      fn();
      return true;
    } catch {
      return false;
    }
  };
  for (const t of left.tickets) {
    if (working(t)) continue;
    const isThePr = t.id === row.ticket || (t.branch !== null && t.branch === row.head_ref);
    const merged = row.state === "MERGED" && isThePr && attempt(() => setStatus(db, actor, t.id, "done", { reason: why, merged: true }));
    if (merged || attempt(() => setStatus(db, actor, t.id, "cancelled", { reason: why }))) out.closed.push(t.id);
  }
  for (const id of left.asks) if (attempt(() => withdrawAsk(db, actor, id, `${why}: nothing is left to decide`))) out.withdrawn.push(id);
  prItems.unpendExcept(db, row.key, []);
  if (!prClosedNoted(db, row.key, row.head_sha)) {
    event(db, actor, "pr_closed", row.ticket, {
      pr: row.key,
      state: row.state,
      url: row.url,
      head: row.head_sha ?? "",
      ...(row.shepherd ? {} : { followed: false }),
      ...(out.closed.length ? { closed: out.closed } : {}),
      ...(out.withdrawn.length ? { withdrawn: out.withdrawn } : {}),
    });
    out.announced = true;
    if (row.ticket)
      noteFromRadar(db, row.ticket, "pr", [
        `Pull request ${row.state === "MERGED" ? "merged" : "closed without merging"}${row.url ? `: ${row.url}` : ""}`,
      ]);
  }
  return out;
}

/** The close-out for every merged or closed PR Radar knows. Returns the PRs that had something to close or announce. */
export function closeOutAll(db: Db, actor: Actor): string[] {
  const done: string[] = [];
  for (const key of closedPrKeys(db)) {
    const row = prs.get(db, key);
    if (!row) continue;
    const r = closeOutPr(db, actor, row);
    if (r.closed.length || r.withdrawn.length || r.announced) done.push(key);
  }
  return done;
}

/** Reads the base build of every merged PR that waits on one (one light request each) and settles its own ticket:
 *  green, done; red, to the lead in the backlog, naming the failing checks and the merge commit (a ticket is filed
 *  for the lead when the PR has none open); nothing passed or failed within BASE_BUILD_WAIT_MS, done with a note. A
 *  build whose every failure is the runner's (`Check.infra`) is run again once for its commit, where the forge can,
 *  and waited on again; failing so a second time is red. A read that fails is logged and tried on the next read.
 *  Returns the PRs whose build settled. */
export function followBaseBuilds(c: { db: Db; gh: Forge; log: Logger }, actor: Actor, now = nowMs()): string[] {
  const settled: string[] = [];
  for (const { key } of awaitingBaseBuild(c.db)) {
    const row = prs.get(c.db, key);
    const before = row && baseBuildOf(row);
    if (!row || !before || before.result !== "waiting") continue;
    let read: MergeBuild | null;
    const forge = c.gh.forRepo?.(row.owner, row.name) ?? c.gh;
    const pr = { owner: row.owner, name: row.name, number: row.number };
    try {
      read = forge.mergeBuild(pr);
    } catch (e) {
      c.log.warn("pr.base_build_failed", `couldn't read the base build of ${key}'s merge: ${(e as Error).message}`);
      continue;
    }
    const repo = row.repo ? findRepo(c.db, row.repo) : null;
    const checks = (read?.checks ?? []).map((x) =>
      repo && x.state === "fail" && ignoresCheck(repo, x.name) ? { ...x, ignored: true } : x,
    );
    const failed = checks.filter(fails);
    const failing = failed.map((x) => x.name);
    const sha = read?.sha ?? before.sha;
    if (failed.length && failed.every((x) => x.infra) && sha && before.rerun?.sha !== sha && forge.caps.rerunFailed) {
      try {
        forge.rerunFailed(pr, failed);
        const rerun = { sha, checks: failing, at: now };
        prs.patch(c.db, key, { base_build: JSON.stringify({ ...before, sha, failing, at: now, rerun } satisfies BaseBuild) });
        event(c.db, actor, "pr_base_build_rerun", row.ticket, {
          pr: key,
          sha,
          checks: failing,
          why: failed.map((x) => `${x.name}: ${x.infra}`).join("; "),
        });
        continue;
      } catch (e) {
        if (e instanceof StillRunning) continue; // no verdict until the run ends: a later read runs it again
        c.log.warn("pr.base_build_rerun_failed", `couldn't run ${key}'s base build again: ${(e as Error).message}`);
      }
    }
    const passed = checks.length > 0 && checks.every((x) => x.state === "pass" || x.state === "skipped" || x.ignored);
    const result: BaseBuild["result"] = failing.length
      ? "red"
      : passed
        ? "green"
        : now - before.since >= BASE_BUILD_WAIT_MS
          ? "unsettled"
          : "waiting";
    const build: BaseBuild = { ...before, result, sha, failing, at: now };
    prs.patch(c.db, key, { base_build: JSON.stringify(build) });
    if (result === "waiting") continue;
    settleBaseBuild(c.db, actor, row, build);
    settled.push(key);
  }
  return settled;
}

function settleBaseBuild(db: Db, actor: Actor, row: PrRow, b: BaseBuild): void {
  const commit = b.sha ? b.sha.slice(0, 10) : "its merge commit";
  const base = row.base_ref ?? "the base";
  const own = row.ticket ? getTicket(db, row.ticket) : null;
  // Its own ticket, unless it went to the lead because the PR was gone before it started: that's the lead's.
  const open = own && ["backlog", "todo", "review"].includes(own.status) && !goneBeforeStartNoted(db, own.id, row.key) ? own : null;
  let ticket: string | null = open?.id ?? null;
  if (b.result === "red") {
    const seen = sameFailures(db, row, b.failing);
    const again =
      b.rerun && b.rerun.sha === b.sha ? ` It failed on the runner first (${b.rerun.checks.join(", ")}) and was run again once.` : "";
    const why = `the build of ${commit} on ${base} (${row.key}'s merge) failed: ${b.failing.join(", ")}.${again}${seen ? ` ${seen}` : ""} Yours to decide: file a fix onto ${base}, or revert ${row.key} (rounds never run on a merged PR)`;
    if (open) {
      tickets.patch(db, open.id, { assignee: "lead" });
      if (open.status !== "backlog") setStatus(db, actor, open.id, "backlog", { reason: why, toLead: true });
      else tickets.patch(db, open.id, { backlog_why: why });
    } else
      ticket = createTicket(db, actor, {
        title: `Base build red after ${row.key} merged`.slice(0, 120),
        repo: row.repo,
        status: "backlog",
        assignee: "lead",
        priority: 1,
        labels: ["pr", "base-build"],
        brief: `${why}\n\nThe PR: ${row.url}. The commit: ${b.sha ?? "unknown"}.`,
        backlogWhy: why,
      }).id;
    event(db, actor, "pr_base_build", ticket, { pr: row.key, result: "red", sha: b.sha, failing: b.failing, base, url: row.url });
    return;
  }
  const why =
    b.result === "green"
      ? `${row.key} was merged and the build of ${commit} on ${base} is green`
      : `${row.key} was merged; the build of ${commit} on ${base} didn't pass or fail within ${BASE_BUILD_WAIT_MS / 3_600_000}h, so Radar stopped waiting on it`;
  if (open && open.status !== "todo") setStatus(db, actor, open.id, "done", { reason: why, merged: true });
  if (b.result === "green") noteGreenAfterRed(db, actor, row, commit);
  event(db, actor, "pr_base_build", ticket, { pr: row.key, result: b.result, sha: b.sha, base, url: row.url });
}

/** What else says the checks failing on a base build aren't the merge's own: the same checks failing on open PRs in the
 *  repo (as last read), or on an earlier merge's base build. Empty when nothing does. */
function sameFailures(db: Db, row: PrRow, failing: string[]): string {
  if (!failing.length || !row.repo) return "";
  const names = new Set(failing);
  const others = prs.list(db, { repo: row.repo }).filter((r) => r.key !== row.key);
  const open = others.filter((r) => {
    if (r.state !== "OPEN") return false;
    const snap = (JSON.parse(r.status) as { snap?: PrSnap }).snap;
    return (snap?.checks ?? []).some((c) => fails(c) && names.has(c.name));
  });
  const earlier = others.filter((r) => {
    const bb = baseBuildOf(r);
    return r.base_ref === row.base_ref && bb?.result === "red" && bb.failing.some((f) => names.has(f));
  });
  const said = [
    open.length
      ? `the same check fails on ${open.length} open PR(s): ${open
          .slice(0, 4)
          .map((r) => r.key)
          .join(", ")}`
      : "",
    earlier.length
      ? `it failed on an earlier merge's build too (${earlier
          .slice(0, 3)
          .map((r) => r.key)
          .join(", ")})`
      : "",
  ].filter(Boolean);
  return said.length
    ? `Not only this merge: ${said.join("; ")}, so it may be flaky or already broken on ${row.base_ref ?? "the base"}.`
    : "";
}

/** A later base build that's green: noted on the lead's open "base build red" tickets for the same base, since it may
 *  mean the failure was flaky or is fixed. */
function noteGreenAfterRed(db: Db, actor: Actor, row: PrRow, commit: string): void {
  if (!row.repo) return;
  for (const t of tickets.list(db, { repo: row.repo, status: "backlog" })) {
    const why = t.backlog_why ?? "";
    if (!why.startsWith("the build of ") || !why.includes(` on ${row.base_ref ?? ""} (`) || !why.includes(" failed: ")) continue;
    const note = `Later: the build of ${commit} on ${row.base_ref} (${row.key}'s merge) is green.`;
    if (t.handoff.includes(note)) continue;
    tickets.patch(db, t.id, { handoff: [t.handoff, note].filter(Boolean).join("\n\n"), updated_at: nowMs() });
    event(db, actor, "updated", t.id, { changes: { handoff: ["…", note] } });
  }
}

/** A PR's own ticket handed back while the PR isn't shepherded closes: nothing follows it (no rounds, no waiting on
 *  the merge). One that waits on a decision or an answer stays open for it. Returns whether it closed. */
export function closeUnfollowedHandBack(db: Db, actor: Actor, id: string): boolean {
  const row = prs.find(db, { ticket: id });
  const t = getTicket(db, id);
  if (!t || row?.kind !== "ours" || row.shepherd || !(t.status === "review" || runHeld(t)) || UNDECIDED.includes(t.outcome ?? ""))
    return false;
  setStatus(db, actor, id, "done", { reason: `shepherding ${row.key} is off: its work is handed back, and nothing more follows it` });
  return true;
}

/** The PR a ticket works on or for: its own PR, the one a step-back is labelled with, an open PR in its repo whose head
 *  branch is the ticket's branch, or the PR whose head branch is its base (work stacked on it). */
export function tiedPr(db: Db, t: Pick<Ticket, "id" | "repo" | "branch" | "base" | "labels" | "stage">): PrRow | null {
  const own = prs.find(db, { ticket: t.id });
  if (own) return own;
  const label = t.stage === STAGE.stepback ? t.labels.find((l) => l.startsWith("pr:"))?.slice(3) : undefined;
  if (label) {
    const row = prs.get(db, label);
    if (row) return row;
  }
  if (!t.repo) return null;
  const hit =
    (t.branch ? prWithHead(db, t.repo, t.branch, true) : undefined) ?? (t.base ? prWithHead(db, t.repo, t.base, false) : undefined);
  return hit ? (prs.get(db, hit.key) ?? null) : null;
}

/** Whether `t` is follow-through on a PR still open: the PR's own ticket (a shepherd round, or a review of a PR the
 *  person was asked to review) or a step-back labelled with it. A stream hold stops these only when held with --all
 *  (src/tasks/autonomy.ts startBlock). Work stacked on a PR's branch is new work, not follow-through. */
export function prFollowThrough(db: Db, t: Pick<Ticket, "id" | "repo" | "branch" | "base" | "labels" | "stage"> | null): PrRow | null {
  if (!t) return null;
  const own = prs.find(db, { ticket: t.id });
  const row = own ?? (t.stage === STAGE.stepback ? tiedPr(db, t) : null);
  if (row?.state !== "OPEN") return null;
  if (own || t.labels.includes(`pr:${row.key}`)) return row;
  return null;
}

/** How old the follower's last read may be for a PR it has open to count as open now. */
const FRESH_READ_MS = 3 * 60_000;

/** Before a worker starts on `t`: whether the PR it's tied to is gone (merged or closed). The PR's state is read live
 *  from the forge (one request) when Radar has it as open and the follower's last read is old. When it's gone, nothing
 *  starts and no attempt is spent: the PR is closed out, and `t` goes to the lead in the backlog to decide
 *  (`pr_gone_before_start`). A read that fails says nothing: the work starts, and the failure is logged. While the
 *  follower's reads fail nothing is asked at all, so a git host that isn't answering holds up no start. A ticket the
 *  lead queued again after such a hand-back starts. */
export function prGoneBeforeStart(
  c: { db: Db; gh?: Forge; log: Logger },
  actor: Actor,
  t: Ticket,
): { pr: string; state: PrSnap["state"] } | null {
  const row = tiedPr(c.db, t);
  // Queued again after it was handed to the lead for this PR (gone before it started, or its base build red): the
  // lead's decision, so it starts.
  if (!row || goneBeforeStartNoted(c.db, t.id, row.key) || baseRedNoted(c.db, t.id, row.key)) return null;
  let state = row.state;
  const poll = lastPoll(c.db);
  const known = poll.failed !== null || nowMs() - (poll.at ?? 0) < FRESH_READ_MS;
  if (state === "OPEN" && c.gh && !known) {
    try {
      const forge = c.gh.forRepo?.(row.owner, row.name) ?? c.gh;
      state = forge.prState({ owner: row.owner, name: row.name, number: row.number }) ?? "OPEN";
    } catch (e) {
      c.log.warn(
        "conductor.pr_state_failed",
        `couldn't read ${row.key}'s state before starting ${t.id}; starting it: ${(e as Error).message}`,
        {
          task: t.id,
        },
      );
      return null;
    }
  }
  if (!ended(state)) return null;
  const gone = state as "MERGED" | "CLOSED";
  if (row.state !== gone) prs.patch(c.db, row.key, { state: gone, updated_at: nowMs() });
  const why = `${row.key} was ${verb(gone)} before ${t.id} started: yours to decide (cancel it, or re-brief it${t.base ? ` onto a base other than ${t.base}` : ""} and queue it)`;
  // The ticket is the lead's before the close-out runs, so the close-out leaves it alone.
  tickets.patch(c.db, t.id, { assignee: "lead" });
  event(c.db, actor, "pr_gone_before_start", t.id, { pr: row.key, state: gone, stage: stageOf(t), url: row.url });
  setStatus(c.db, actor, t.id, "backlog", { reason: why });
  closeOutPr(c.db, actor, { ...row, state: gone });
  c.log.info("conductor.pr_gone", why, { task: t.id });
  return { pr: prKey(row), state: gone };
}
