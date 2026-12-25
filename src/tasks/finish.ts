// Ending a run from outside its loop: `finish` hands a claimed ticket back (saves and frees its checkout, releases the
// claim, pushes the branch when the repo's push_on covers it), and `handBackClaimed` does it for someone other than the
// run (the lead, the person, the web UI, `radar patch ticket --status`), asking a worker still running it to stop
// first. The worker's own end of run is in src/conductor/worker.ts, which calls `finish`; the conductor sweeps stops
// nobody answered (handOnUnansweredStops). This sits below both, so the records API (src/resources/registry.ts) can
// hand a claimed ticket back without importing up a layer.
import type { Actor, Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import { inProgressClaims, lastSlotRelease, lastStopAskedAt, lastStopRequest } from "../data/queries/conductor.ts";
import * as workers from "../data/tables/workers.ts";
import type { Forge } from "../forge/forge.ts";
import { noteHandback } from "../learn/code-edits.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { releaseSlot, withCheckout } from "../pool/pool.ts";
import { pushTicketBranch, type Repo } from "../pool/repos.ts";
import { unshipped, unshippedHelp } from "../pool/ship.ts";
import { closeUnfollowedHandBack } from "../prs/closeout.ts";
import { forgePush } from "../prs/prs.ts";
import { mustGet, release, type Ticket } from "./tickets.ts";

/** `gh` and `slugOf`: the git host and where each repo is on it, when the caller has them (the incident simulator);
 *  without them, each repo's remote says. */
export type WorkerCtx = { db: Db; home: Home; cfg: Config; log: Logger; gh?: Forge; slugOf?: (r: Repo) => string | null };

export function endWorker(db: Db, ticket: string, epoch: number, outcome: string, now = nowMs()): void {
  workers.end(db, ticket, epoch, outcome, now);
}

export const FINISH_TO = ["review", "done", "todo", "cancelled"] as const;
export type FinishTo = (typeof FINISH_TO)[number];

/** Hands a claimed ticket back: saves and frees its slot, moves the ticket to `to`, then pushes its branch when the
 * repo's push_on policy covers `to`. Asked for done with work that hasn't shipped, it goes to review instead. Safe to
 * call twice: a ticket no longer claimed under `epoch` is left alone. */
export function finish(
  c: WorkerCtx,
  actor: Actor,
  id: string,
  epoch: number,
  asked: FinishTo,
  o: {
    handoff?: string;
    error?: string;
    agentDown?: boolean;
    overTime?: boolean;
    quick?: boolean;
    handedBack?: boolean;
    retryAt?: number;
    /** The agent is still running in the checkout: it's released at its exit instead (finishRun). */
    keepSlot?: boolean;
    /** For the lead or the person to decide what comes next: to review, out of its run's hands (ReleaseOutcome). */
    decide?: boolean;
  } = {},
): Ticket | null {
  const t = mustGet(c.db, id);
  if (t.status !== "in_progress" || !t.claimed_by || t.claim_epoch !== epoch) return null;
  const log = c.log.with({ task: id });
  const pc = { db: c.db, home: c.home, log, actor, budget: c.cfg.budget };
  const { wip } = o.keepSlot ? { wip: null } : releaseSlot(pc, id);
  // Done means its work shipped (src/pool/ship.ts): handed straight to done with commits of its own that never did, it
  // goes to review instead, where the person or the lead sends it through the review gate.
  const left = asked === "done" ? unshipped(c.db, t) : null;
  if (left) event(c.db, actor, "unshipped_to_review", id, { epoch, commits: left.commits.length, land: left.land });
  const to: FinishTo = left ? "review" : asked;
  const handoff = [
    o.handoff,
    wip ? `(Radar saved uncommitted work as ${wip} on ${t.branch}.)` : "",
    left ? `(Handed back as done, but ${unshippedHelp(id, left)}. It waits in review.)` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const out =
    to === "todo"
      ? {
          to,
          handoff: handoff || undefined,
          error: o.error,
          agentDown: o.agentDown,
          overTime: o.overTime,
          quick: o.quick,
          handedBack: o.handedBack,
          retryAt: o.retryAt,
        }
      : to === "review"
        ? { to, handoff: handoff || undefined, decide: Boolean(o.decide || left) }
        : { to, handoff: handoff || undefined };
  const after = release(c.db, actor, id, epoch, out, { maxAttempts: c.cfg.maxAttempts, retryBaseMs: c.cfg.retryBaseMs });
  // A run sent back to the queue with an error failed; without one (a round, a step-back, a re-brief) it handed on.
  endWorker(c.db, id, epoch, to === "todo" && o.error ? "failed" : to);
  log.info("worker.finish", `${id} -> ${after.status}`, { epoch });
  if (to === "review") noteHandback(c.db, actor, after);
  if (to === "review" || to === "done")
    pushTicketBranch(pc, after, to, (remote, refspec) =>
      withCheckout(pc, id, (s) => forgePush({ db: c.db, home: c.home, cfg: c.cfg }, s.path, [remote, refspec], t.branch ?? id)),
    );
  // A PR's own ticket whose PR Radar doesn't shepherd closes once its work is handed back: after the push, so its
  // round's commits are on the PR.
  if (to === "review") closeUnfollowedHandBack(c.db, actor, id);
  return mustGet(c.db, id);
}

/** How long a stop asked of a running worker may take before it's handed on without it (its worker may be gone). */
export const STOP_WAIT_MS = 45_000;

/** Hands back a claimed ticket for someone other than its run (the lead, the person, the web UI). While a worker on
 * this machine still runs it, that run is asked to stop instead ("asked"): it stops its agent, saves what's
 * uncommitted as a WIP commit and hands the ticket on itself, so the checkout goes back to the pool only once nothing
 * writes to it. Otherwise it's `finish`. */
export function handBackClaimed(
  c: WorkerCtx,
  actor: Actor,
  id: string,
  to: FinishTo,
  o: { handoff?: string } = {},
): Ticket | null | "asked" {
  const t = mustGet(c.db, id);
  if (t.status !== "in_progress" || !t.claimed_by) return null;
  const live = workers.runningHere(c.db, id, t.claim_epoch);
  if (!live) return finish(c, actor, id, t.claim_epoch, to, { ...o, decide: true });
  event(c.db, actor, "stop_requested", id, { epoch: t.claim_epoch, to, ...(o.handoff ? { handoff: o.handoff } : {}) });
  c.log.info("worker.stop_asked", `asked ${id}'s worker to stop and hand it to ${to}`, { task: id });
  return "asked";
}

/** Waits (blocking: for the CLI) until the run asked to stop has handed the ticket on, up to STOP_WAIT_MS; past that
 * it's handed on from here. Returns the ticket and the WIP commit the release saved, if any. */
export function awaitStop(c: WorkerCtx, id: string, waitMs = STOP_WAIT_MS): { ticket: Ticket; wip: string | null; answered: boolean } {
  const epoch = mustGet(c.db, id).claim_epoch;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  let answered = false;
  for (const until = nowMs() + waitMs; nowMs() < until; ) {
    const t = mustGet(c.db, id);
    if (t.status !== "in_progress" || !t.claimed_by || t.claim_epoch !== epoch) {
      answered = true;
      break;
    }
    Atomics.wait(nap, 0, 0, 500);
  }
  if (!answered) handOnUnanswered(c, id, epoch);
  const rel = lastSlotRelease(c.db, id) as { wip?: string | null } | undefined;
  return { ticket: mustGet(c.db, id), wip: rel ? (rel.wip ?? null) : null, answered };
}

/** A stop that was asked and never answered (the worker is gone, or hung): hand the ticket where it was asked to go. */
function handOnUnanswered(c: WorkerCtx, id: string, epoch: number): void {
  const req = stopRequest(c.db, id, epoch);
  if (!req) return;
  finish(c, req.by as Actor, id, epoch, req.to, { handoff: req.handoff, decide: true });
  endWorker(c.db, id, epoch, "stopped");
  c.log.warn("worker.stop_unanswered", `${id}'s worker didn't stop when asked; handed it to ${req.to} without it`, { task: id });
}

/** The conductor's sweep: running tickets whose asked-for stop has gone unanswered past STOP_WAIT_MS. */
export function handOnUnansweredStops(c: WorkerCtx, now = nowMs()): string[] {
  const out: string[] = [];
  for (const t of inProgressClaims(c.db)) {
    const at = lastStopAskedAt(c.db, t.id, t.claim_epoch);
    if (at !== undefined && now - at > STOP_WAIT_MS) {
      handOnUnanswered(c, t.id, t.claim_epoch);
      out.push(t.id);
    }
  }
  return out;
}

/** A stop asked of a running worker (`radar done <id>` by the lead or the person): where the ticket goes once the
 *  run has stopped its agent and saved its work. Null when none was asked. */
export function stopRequest(
  db: WorkerCtx["db"],
  id: string,
  epoch: number,
): { to: "review" | "done" | "todo" | "cancelled"; by: string; handoff?: string } | null {
  const r = lastStopRequest(db, id, epoch);
  if (!r) return null;
  const p = r.payload as { to: "review" | "done" | "todo" | "cancelled"; handoff?: string };
  return { to: p.to, by: r.actor, handoff: p.handoff };
}
