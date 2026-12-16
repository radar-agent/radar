// Asking reviewers to look again. A reviewer who requested changes isn't told when they're addressed, so the PR waits on
// them. Once every change a reviewer requested is addressed (`ReviewWait.addressed`, src/prs/findings.ts) and no round
// is pending on the PR, the follower re-requests their review with a comment listing what changed: once per review of
// theirs (`pr_rerequested`, or `pr_rerequest_failed` when the forge refused), never while the forge already lists them
// as requested. `radar pr rerequest` does the same by hand. Re-requesting is a forge capability (`Forge.requestReview`);
// a forge without it says so.

import { type Actor, type Db, event } from "../data/db.ts";
import { rerequestedFor } from "../data/queries/prs.ts";
import * as tickets from "../data/tables/tickets.ts";
import type { Forge, PrSnap } from "../forge/forge.ts";
import type { Config } from "../lib/config.ts";
import type { Logger } from "../lib/log.ts";
import { getTicket } from "../tasks/tickets.ts";
import { type Actionable, clip, type ReviewWait, reviewWaits, verdicts } from "./findings.ts";
import { PrError } from "./review-draft.ts";
import { ledgerOf, needPowers, nodeOf, ownPr, type PrRow, prStatus, rereadAfterWrite } from "./row.ts";

type Ctx = { db: Db; cfg: Pick<Config, "prPowers" | "prRerequest">; gh: Forge; log?: Logger };

const ref = (r: PrRow) => ({ owner: r.owner, name: r.name, number: r.number });
const short = (sha: string | null) => (sha ? sha.slice(0, 7) : "");

/** The forge the PR is on, and whether it can re-request a review there. */
function forgeOf(c: Pick<Ctx, "gh">, row: PrRow): Forge {
  return c.gh.forRepo?.(row.owner, row.name) ?? c.gh;
}

/** The comment that goes with a re-request: for each reviewer, what became of their threads and their review's
 *  points, and the commits since their review. */
export function rerequestNote(snap: PrSnap, waits: ReviewWait[], named: string[]): string {
  const lines: string[] = [];
  for (const who of named) {
    const w = waits.find((x) => x.reviewer === who);
    if (!w) {
      lines.push(`Re-requesting a review from ${who}.`);
      continue;
    }
    lines.push(`Re-requesting a review from ${who}: everything in their review is addressed.`);
    for (const { thread, how } of w.handled.slice(0, 12)) {
      const where = thread.path ? `\`${thread.path}${thread.line ? `:${thread.line}` : ""}\`` : "the PR";
      const answer = thread.comments.at(-1);
      lines.push(
        `- ${where}: ${how === "answered" && answer ? clip(answer.body, 200).split("\n")[0] : how === "resolved" ? "resolved" : "changed since (the thread is outdated)"}`,
      );
    }
    if (w.handled.length > 12) lines.push(`- and ${w.handled.length - 12} more thread(s)`);
    if (w.notChanged) lines.push(`- not changed, as decided: ${clip(w.notChanged, 160).split("\n")[0]}`);
    if (w.review.commit && w.review.commit !== snap.headSha)
      lines.push(`- commits since that review: \`${short(w.review.commit)}..${short(snap.headSha)}\``);
  }
  return lines.join("\n");
}

/** Re-requests `reviewers`' reviews on one of Radar's own PRs (null: everyone whose latest verdict requests changes),
 *  with one comment saying what changed, from the PR as Radar last read it. Returns who was asked. The lead's or the
 *  person's (`radar pr rerequest`): `by` names them on the event. */
export function rerequestReview(c: Ctx, actor: Actor, row: PrRow, reviewers: string[] | null): string[] {
  ownPr(row);
  needPowers(c.cfg, "reply");
  const s = prStatus(row);
  if (!s) throw new PrError(`Radar hasn't read ${row.key} yet (radar pr sync)`);
  const viewer = s.viewer ?? s.snap.author;
  const who = reviewers ?? [...verdicts(s.snap, viewer).values()].filter((r) => r.state === "CHANGES_REQUESTED").map((r) => r.author);
  if (!who.length)
    throw new PrError(`nobody's request for changes on ${row.key} is waiting: name the reviewer (radar pr rerequest <pr> <login>)`);
  askAgain(c, actor, row, s.snap, reviewWaits(s.snap, viewer, ledgerOf(c.db, row.key)), who, { by: actor });
  return who;
}

/** Asks `who` to review again on the forge, then comments what changed (a failed comment doesn't undo the request). */
function askAgain(c: Ctx, actor: Actor, row: PrRow, snap: PrSnap, waits: ReviewWait[], who: string[], o: { by?: Actor } = {}): void {
  const forge = forgeOf(c, row);
  if (!forge.requestReview) throw new PrError(`${forge.host} can't re-request a review from Radar: ask the reviewer on the PR`);
  const requests = who.map((reviewer) => ({ reviewer, review: waits.find((w) => w.reviewer === reviewer)?.review.id ?? null }));
  const by = o.by ? { by: o.by } : {};
  try {
    forge.requestReview(ref(row), who);
  } catch (e) {
    const why = (e as Error).message.slice(0, 300);
    event(c.db, actor, "pr_rerequest_failed", row.ticket, { pr: row.key, requests, head: snap.headSha, why, ...by });
    throw new PrError(`${forge.host} refused to re-request the review: ${why}`);
  }
  let commented = true;
  try {
    c.gh.comment(nodeOf(row), rerequestNote(snap, waits, who));
  } catch (e) {
    commented = false;
    c.log?.warn("pr.rerequest_comment", `${row.key}: ${(e as Error).message.slice(0, 200)}`);
  }
  rereadAfterWrite(c.db, row.key);
  event(c.db, actor, "pr_rerequested", row.ticket, { pr: row.key, url: row.url, requests, head: snap.headSha, commented, ...by });
}

/** Whether a round is queued or running on the PR: its fixes may not all be pushed yet. */
function roundPending(db: Db, row: PrRow, snap: PrSnap): boolean {
  const t = row.ticket ? getTicket(db, row.ticket) : null;
  if (t?.status === "todo" || t?.status === "in_progress") return true;
  return !!row.repo && tickets.exists(db, { status: "in_progress", branch: snap.headRef, repo: row.repo });
}

/** The follower's part, on each read of a shepherded PR with nothing queued for a round: reviewers whose requested
 *  changes are all addressed, and not bots (a bot re-reviews by itself), get their review re-requested once per review
 *  of theirs, unless the forge already lists them as requested. Returns each addressed reviewer and whether their
 *  review is requested again. A forge that refuses is recorded (`pr_rerequest_failed`) and not asked again for that
 *  review. */
export function rerequestAddressed(
  c: Ctx,
  actor: Actor,
  row: PrRow,
  snap: PrSnap,
  a: Pick<Actionable, "reviews">,
  o: { act: boolean },
): { reviewer: string; requested: boolean }[] {
  const addressed = a.reviews.filter((w) => w.addressed && !w.bot);
  const done = (w: ReviewWait) => snap.reviewRequested.includes(w.reviewer) || rerequestedFor(c.db, row.key, w.reviewer, w.review.id);
  const due = addressed.filter((w) => !done(w));
  const can =
    o.act &&
    due.length > 0 &&
    c.cfg.prRerequest !== "off" &&
    c.cfg.prPowers === "push-reply" &&
    row.kind === "ours" &&
    !!forgeOf(c, row).requestReview &&
    !roundPending(c.db, row, snap);
  if (can) {
    try {
      askAgain(
        c,
        actor,
        row,
        snap,
        a.reviews,
        due.map((w) => w.reviewer),
      );
    } catch (e) {
      c.log?.warn("pr.rerequest_failed", `${row.key}: ${(e as Error).message.slice(0, 300)}`);
    }
  }
  return addressed.map((w) => ({ reviewer: w.reviewer, requested: done(w) }));
}
