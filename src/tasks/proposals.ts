// A worker that finds its ticket already done, or its brief wrong, hands back with `--outcome already-done|propose`.
// The lead decides each one: accept (the ticket closes, or starts again on a revised brief) or reject (back to the
// queue with the reason). Every decision is an event, and rejected proposals are counted next to accepted ones.
//
// Two kinds close differently. Work with commits of its own that haven't shipped never closes (src/pool/ship.ts):
// accepting it sends it back for one hand-back through the review gate, which opens its PR, or lands it when it lands
// locally. A review step-back (role stepback) closes
// either way, and closing it puts its parked target back on the queue (setStatus, src/tasks/tickets.ts). A PR's
// step-back closes either way too, and the follower's rounds on the PR resume; a revised brief for it is the next
// round's, which the caller queues (`radar proposal accept`: queueRound), never the read-only step-back's own.
import { type Actor, type Db, event } from "../data/db.ts";
import { briefChangedSinceOutcome, proposalDecisions } from "../data/queries/tasks.ts";
import * as prItems from "../data/tables/pr-items.ts";
import * as prs from "../data/tables/prs.ts";
import * as tickets from "../data/tables/tickets.ts";
import { createEntry } from "../memory/journal.ts";
import { unshipped } from "../pool/ship.ts";
import { STAGE } from "./stages.ts";
import { getTicket, patchTicket, setStatus, stepBackPr, stepBackTarget, type Ticket, TicketError } from "./tickets.ts";

const PENDING = ["already-done", "propose"];

/** Whether `t` is a worker's proposal waiting on the lead's decision. */
export const isProposal = (t: Pick<Ticket, "status" | "outcome">) => t.status === "review" && PENDING.includes(t.outcome ?? "");

function pending(db: Db, id: string): Ticket {
  const t = getTicket(db, id);
  if (!t) throw new TicketError(`no ticket ${id}`);
  if (!isProposal(t)) throw new TicketError(`${id} has no proposal waiting (it's ${t.status}${t.outcome ? `, ${t.outcome}` : ""})`);
  return t;
}

const firstLines = (s: string, n = 600) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const append = (handoff: string, note: string) => [handoff.trim(), note].filter(Boolean).join("\n\n");

/** Accepts a proposal. With a revised brief the ticket starts again on it; without one it closes (already done, or the
 * proposal needs no further work here), unless it has commits of its own that haven't shipped: those go through review
 * first, so it goes back for a plain hand-back, which opens its PR or lands it. A step-back closes either way; its
 * brief is its target's new brief. */
export function acceptProposal(db: Db, actor: Actor, id: string, why: string, brief?: string): Ticket {
  if (!why.trim()) throw new TicketError("say why (--why): it's what the journal keeps");
  const t = pending(db, id);
  const target = t.stage === STAGE.stepback ? stepBackTarget(t) : null;
  const pr = target ? null : stepBackPr(t);
  const rebrief = brief?.trim() ?? "";
  const left = rebrief || target || pr ? null : unshipped(db, t);
  createEntry(db, actor, {
    type: "decision",
    title: `Accepted ${id}'s ${t.outcome}: ${t.title}`.slice(0, 200),
    why: why.trim(),
    decided_by: actor,
    context: `The worker's case: ${firstLines(t.handoff)}`,
    choice: target
      ? `closed; ${target} goes back on the queue${rebrief ? " on a revised brief" : ""}`
      : pr
        ? `closed; rounds on ${pr} resume${rebrief ? ", the next on a revised brief" : ""}`
        : rebrief
          ? "re-briefed and requeued"
          : left
            ? `requeued for review: its commits ${left.land === "local" ? "land locally" : "go out as a PR"}`
            : "closed",
  });
  event(db, actor, "proposal_decided", id, {
    outcome: t.outcome,
    accepted: true,
    rebriefed: Boolean(rebrief),
    ...(left ? { review: left.commits.length, land: left.land } : {}),
  });
  if (target || pr) {
    if (target && rebrief && getTicket(db, target)) patchTicket(db, actor, target, { brief: rebrief });
    setStatus(db, actor, id, "done", { reason: `proposal accepted: ${why.trim().slice(0, 120)}` });
  } else if (rebrief) {
    if (rebrief !== t.brief.trim()) patchTicket(db, actor, id, { brief: rebrief });
    tickets.patch(db, id, { outcome: null });
    setStatus(db, actor, id, "todo", { reason: "proposal accepted: revised brief" });
  } else if (left) {
    const how = left.land === "local" ? "they land" : "its PR opens";
    const ships = `${left.commits.length} commit(s) on ${t.branch} ${left.land === "local" ? `land locally on ${left.onto}` : "go out as a pull request"}`;
    // Already done: what's there ships as it is. A proposal: the worker carries out what it proposed, then hands back.
    const next =
      t.outcome === "propose"
        ? `Your proposal was accepted (${why.trim()}): do it your way, as your handoff above says, then hand back with \`radar done\` (no --outcome) so the review gate reads the change and ${how}. Your ${ships}; keep the pull request draft true to the whole change.`
        : `Your ${t.outcome} was accepted (${why.trim()}). The ${ships}, and nothing ships unreviewed: hand back with \`radar done\` (no --outcome) so the review gate reads them and ${how}. Keep the pull request draft true to them. Change nothing else unless the review asks. If they shouldn't ship, say so in your handoff and leave the branch alone.`;
    patchTicket(db, actor, id, { handoff: append(t.handoff, `## Accepted; its commits go through review\n${next}`) });
    tickets.patch(db, id, { outcome: null });
    setStatus(db, actor, id, "todo", { reason: `proposal accepted: its commits go through review before ${how}` });
  } else setStatus(db, actor, id, "done", { reason: `proposal accepted: ${why.trim().slice(0, 120)}` });
  return getTicket(db, id) as Ticket;
}

/** The brief a ticket's proposal was revised to while it waited (its own brief, edited after the hand-back), or null.
 *  A step-back's revised brief is its target's or its PR's next round's, so its own edited brief is none. */
export function revisedBrief(db: Db, id: string): string | null {
  const t = getTicket(db, id);
  if (!t || !isProposal(t) || t.stage === STAGE.stepback || stepBackPr(t)) return null;
  return briefChangedSinceOutcome(db, id) && t.brief.trim() ? t.brief : null;
}

/** Rejects a proposal: back to the queue, with the reason in its handoff for the next attempt. A rejected step-back
 *  closes instead, and its target (a ticket's) goes back to the queue with the reason, or its PR's rounds resume. */
export function rejectProposal(db: Db, actor: Actor, id: string, why: string): Ticket {
  if (!why.trim()) throw new TicketError("say why (--why): the next attempt reads it");
  const t = pending(db, id);
  const target = t.stage === STAGE.stepback ? stepBackTarget(t) : null;
  const pr = target ? null : stepBackPr(t);
  createEntry(db, actor, {
    type: "decision",
    title: `Rejected ${id}'s ${t.outcome}: ${t.title}`.slice(0, 200),
    why: why.trim(),
    decided_by: actor,
    context: `The worker's case: ${firstLines(t.handoff)}`,
    choice: target
      ? `closed; ${target} goes back on the queue with the reason`
      : pr
        ? `closed; rounds on ${pr} resume`
        : "requeued with the reason",
  });
  event(db, actor, "proposal_decided", id, { outcome: t.outcome, accepted: false });
  if (target || pr) {
    setStatus(db, actor, id, "cancelled", { reason: `proposal rejected: ${why.trim()}` });
    return getTicket(db, id) as Ticket;
  }
  patchTicket(db, actor, id, { handoff: `${t.handoff}\n\nThe lead rejected this ${t.outcome}: ${why.trim()}`.trim() });
  tickets.patch(db, id, { outcome: null });
  // A PR round's findings set aside as already done are work again (src/prs/prs.ts alreadyDoneSweep).
  const own = prs.keyOfOwnTicket(db, id);
  if (own && t.outcome === "already-done") prItems.undispose(db, own, "already-done");
  setStatus(db, actor, id, "todo", { reason: "proposal rejected" });
  return getTicket(db, id) as Ticket;
}

/** Accepted and rejected proposals over the last `days`, for the briefing and the numbers. */
export function proposalStats(db: Db, since: number): { accepted: number; rejected: number } {
  const r = proposalDecisions(db, since);
  return { accepted: r.a ?? 0, rejected: r.r ?? 0 };
}
