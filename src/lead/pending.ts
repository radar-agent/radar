// What waits on the lead's decision, and reminding it. Each of these reaches the lead once, as news, when it happens;
// a lead that was busy, compacted or between conversations can miss that one line, and nothing else would bring it
// back. So the conductor (each tick) reminds the lead of any that has waited PENDING_MS, at most once per item every
// REMIND_EVERY_MS, with a `lead_pending` event the waker delivers like any news. The briefing and `radar now` list them
// all, with their age, every time (src/context/situation.ts).
//   - a worker's ask to the lead (it goes on to the person by itself after askLeadMs);
//   - a proposal: a worker's or a step-back's case (outcome propose or already-done) waiting in review;
//   - a ticket assigned to the lead, in review or parked after failing (work it lands, requeues or closes).

import type { Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import { eventsOfKinds } from "../data/queries/invariants.ts";
import { listAsks } from "../inbox/asks.ts";
import { nowMs } from "../lib/time.ts";
import { listTickets } from "../tasks/tickets.ts";

/** How long a decision waits before the lead is reminded of it. */
export const PENDING_MS = 15 * 60_000;
/** The least time between two reminders of the same decision. */
export const REMIND_EVERY_MS = 60 * 60_000;

export type Pending = { kind: "ask" | "proposal" | "yours"; id: string; since: number; text: string };

/** Every decision waiting on the lead, oldest first. */
export function leadPending(db: Db): Pending[] {
  const asks = listAsks(db, { status: "open", for: "lead" }).map(
    (a): Pending => ({ kind: "ask", id: a.id, since: a.created_at, text: `${a.id}${a.ticket ? ` (${a.ticket})` : ""}: ${a.question}` }),
  );
  const review = listTickets(db, { status: ["review", "backlog"] });
  const proposals = review
    .filter((t) => t.status === "review" && (t.outcome === "propose" || t.outcome === "already-done"))
    .map(
      (t): Pending => ({
        kind: "proposal",
        id: t.id,
        since: t.updated_at,
        text: `${t.id}${t.role === "stepback" ? " (step-back)" : ""} ${t.outcome === "already-done" ? "says it's already done" : "proposes a change"}: ${t.title}`,
      }),
    );
  const yours = review
    .filter(
      (t) => t.assignee === "lead" && (t.status === "review" || t.last_error) && t.outcome !== "propose" && t.outcome !== "already-done",
    )
    .map((t): Pending => ({ kind: "yours", id: t.id, since: t.updated_at, text: `${t.id} (${t.status}), assigned to you: ${t.title}` }));
  return [...asks, ...proposals, ...yours].sort((a, b) => a.since - b.since);
}

/** Reminds the lead of every decision that has waited PENDING_MS and wasn't in a reminder in the last
 *  REMIND_EVERY_MS: one `lead_pending` event listing them. Returns the ids it reminded of. */
export function remindLead(db: Db, now = nowMs()): string[] {
  const recent = new Set(
    eventsOfKinds(db, ["lead_pending"], now - REMIND_EVERY_MS).flatMap((e) =>
      ((e.p.items as { id: string }[] | undefined) ?? []).map((i) => i.id),
    ),
  );
  const due = leadPending(db).filter((x) => now - x.since >= PENDING_MS && !recent.has(x.id));
  if (!due.length) return [];
  event(db, "conductor", "lead_pending", null, {
    items: due.map((x) => ({ kind: x.kind, id: x.id, since: x.since, text: x.text.slice(0, 200) })),
  });
  return due.map((x) => x.id);
}
