// A PR's end: when it merges or closes, everything Radar holds open for it closes too (its own ticket, its step-backs
// and reviews, the tickets working its branch, the asks about it), and follow-ups stay. And before a worker starts on
// work tied to a PR, the PR is read once to see it's still open: work on a merged or closed PR goes to the lead.
//
// The close-out is idempotent and reads only the database, so the follower runs it for every merged or closed PR on
// every read, whatever path brought the PR there (a read that saw it close, one that failed half-way, `radar pr close`).

import { type Actor, type Db, event } from "../data/db.ts";
import {
  closedPrKeys,
  goneBeforeStartNoted,
  openAsksAboutPr,
  openTiedTickets,
  prClosedNoted,
  prWithHead,
  type TiedTicket,
} from "../data/queries/prs.ts";
import * as prItems from "../data/tables/pr-items.ts";
import * as prs from "../data/tables/prs.ts";
import * as tickets from "../data/tables/tickets.ts";
import { type Forge, type PrSnap, prKey } from "../forge/forge.ts";
import { withdrawAsk } from "../inbox/asks.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { findRepo } from "../pool/repos.ts";
import { setStatus, type Ticket } from "../tasks/tickets.ts";

type PrRow = prs.PrRow;

const ended = (state: string) => state === "MERGED" || state === "CLOSED";
const verb = (state: string) => (state === "MERGED" ? "merged" : "closed");

/** Radar's branch for reviewing a PR (src/prs/prs.ts reviewRound). */
const reviewBranch = (db: Db, row: PrRow): string | null => {
  const repo = row.repo ? findRepo(db, row.repo) : null;
  return repo ? `${repo.branch_prefix}review-${row.number}` : null;
};

/** What a merged or closed PR still holds open: tickets tied to it (follow-ups left out) and asks about it. A ticket
 *  in progress is in the list: its run finishes, and the next close-out closes it. */
export function leftovers(db: Db, row: PrRow): { tickets: TiedTicket[]; asks: string[] } {
  const tied = openTiedTickets(db, {
    key: row.key,
    own: row.ticket,
    repo: row.repo,
    head: row.head_ref,
    reviewBranch: reviewBranch(db, row),
  });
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
export function closeOutPr(db: Db, actor: Actor, row: PrRow): CloseOut {
  const out: CloseOut = { closed: [], withdrawn: [], announced: false };
  if (!ended(row.state)) return out;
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
    if (t.status === "in_progress") continue;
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

/** The PR a ticket works on or for: its own PR, the one a step-back is labelled with, an open PR in its repo whose head
 *  branch is the ticket's branch, or the PR whose head branch is its base (work stacked on it). */
export function tiedPr(db: Db, t: Pick<Ticket, "id" | "repo" | "branch" | "base" | "labels" | "role">): PrRow | null {
  const own = prs.find(db, { ticket: t.id });
  if (own) return own;
  const label = t.role === "stepback" ? t.labels.find((l) => l.startsWith("pr:"))?.slice(3) : undefined;
  if (label) {
    const row = prs.get(db, label);
    if (row) return row;
  }
  if (!t.repo) return null;
  const hit =
    (t.branch ? prWithHead(db, t.repo, t.branch, true) : undefined) ?? (t.base ? prWithHead(db, t.repo, t.base, false) : undefined);
  return hit ? (prs.get(db, hit.key) ?? null) : null;
}

/** Before a worker starts on `t`: whether the PR it's tied to is gone (merged or closed). The PR's state is read live
 *  from the forge (one request) when Radar has it as open. When it's gone, nothing starts and no attempt is spent: the
 *  PR is closed out, and `t` goes to the lead in the backlog to decide (`pr_gone_before_start`). A read that fails
 *  says nothing: the work starts, and the failure is logged. A ticket the lead queued again after such a hand-back
 *  starts. */
export function prGoneBeforeStart(
  c: { db: Db; gh?: Forge; log: Logger },
  actor: Actor,
  t: Ticket,
): { pr: string; state: PrSnap["state"] } | null {
  const row = tiedPr(c.db, t);
  // Queued again after it was handed to the lead for this PR: the lead's decision, so it starts.
  if (!row || goneBeforeStartNoted(c.db, t.id, row.key)) return null;
  let state = row.state;
  if (state === "OPEN" && c.gh) {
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
  event(c.db, actor, "pr_gone_before_start", t.id, { pr: row.key, state: gone, role: t.role ?? "coder", url: row.url });
  setStatus(c.db, actor, t.id, "backlog", { reason: why });
  closeOutPr(c.db, actor, { ...row, state: gone });
  c.log.info("conductor.pr_gone", why, { task: t.id });
  return { pr: prKey(row), state: gone };
}
