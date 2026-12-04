// A worker that finds its ticket already done, or its brief wrong, hands back with `--outcome already-done|propose`
// instead of building on a bad premise. The lead decides each one, after checking it against the code: accept (the
// ticket closes, or starts again on a revised brief) or reject (back to the queue with the reason). Every decision is
// journalled, so the person can audit them, and rejected proposals are counted next to accepted ones.
import { type Actor, type Db, event } from "../data/db.ts";
import { proposalDecisions } from "../data/queries/tasks.ts";
import * as tickets from "../data/tables/tickets.ts";
import { createEntry } from "../memory/journal.ts";
import { getTicket, patchTicket, setStatus, type Ticket, TicketError } from "./tickets.ts";

const PENDING = ["already-done", "propose"];

function pending(db: Db, id: string): Ticket {
  const t = getTicket(db, id);
  if (!t) throw new TicketError(`no ticket ${id}`);
  if (t.status !== "review" || !PENDING.includes(t.outcome ?? ""))
    throw new TicketError(`${id} has no proposal waiting (it's ${t.status}${t.outcome ? `, ${t.outcome}` : ""})`);
  return t;
}

const firstLines = (s: string, n = 600) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Accepts a proposal. With a revised brief the ticket starts again on it; without one it closes (already done, or the
 * proposal needs no further work here). */
export function acceptProposal(db: Db, actor: Actor, id: string, why: string, brief?: string): Ticket {
  if (!why.trim()) throw new TicketError("say why (--why): it's what the journal keeps");
  const t = pending(db, id);
  createEntry(db, actor, {
    type: "decision",
    title: `Accepted ${id}'s ${t.outcome}: ${t.title}`.slice(0, 200),
    why: why.trim(),
    decided_by: actor,
    context: `The worker's case: ${firstLines(t.handoff)}`,
    choice: brief ? "re-briefed and requeued" : "closed",
  });
  event(db, actor, "proposal_decided", id, { outcome: t.outcome, accepted: true, rebriefed: Boolean(brief) });
  if (brief?.trim()) {
    patchTicket(db, actor, id, { brief: brief.trim() });
    tickets.patch(db, id, { outcome: null });
    setStatus(db, actor, id, "todo", { reason: "proposal accepted: revised brief" });
  } else setStatus(db, actor, id, "done", { reason: `proposal accepted: ${why.trim().slice(0, 120)}` });
  return getTicket(db, id) as Ticket;
}

/** Rejects a proposal: back to the queue, with the reason in its handoff for the next attempt. */
export function rejectProposal(db: Db, actor: Actor, id: string, why: string): Ticket {
  if (!why.trim()) throw new TicketError("say why (--why): the next attempt reads it");
  const t = pending(db, id);
  createEntry(db, actor, {
    type: "decision",
    title: `Rejected ${id}'s ${t.outcome}: ${t.title}`.slice(0, 200),
    why: why.trim(),
    decided_by: actor,
    context: `The worker's case: ${firstLines(t.handoff)}`,
    choice: "requeued with the reason",
  });
  event(db, actor, "proposal_decided", id, { outcome: t.outcome, accepted: false });
  patchTicket(db, actor, id, { handoff: `${t.handoff}\n\nThe lead rejected this ${t.outcome}: ${why.trim()}`.trim() });
  tickets.patch(db, id, { outcome: null });
  setStatus(db, actor, id, "todo", { reason: "proposal rejected" });
  return getTicket(db, id) as Ticket;
}

/** Accepted and rejected proposals over the last `days`, for the briefing and the numbers. */
export function proposalStats(db: Db, since: number): { accepted: number; rejected: number } {
  const r = proposalDecisions(db, since);
  return { accepted: r.a ?? 0, rejected: r.r ?? 0 };
}
