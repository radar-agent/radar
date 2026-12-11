// Whether a machine can ready a repo's checkouts: its setup, services and health check (src/pool/steps.ts). A step can
// fail for the branch (a file the step needs that the branch doesn't have yet) or for the machine. The first failure, or
// another for the same ticket, is blamed on that ticket: only it waits (ten minutes, doubling to four hours) and the
// repo's other work goes on. A failure for a second ticket before any run readies a checkout there rules the machine
// out for the repo, when another machine can take the repo's work: its tickets go there at once, and this one is tried
// again after the same backoff. With nowhere else to go, each ticket keeps its own wait (a branch that lacks what the
// step needs mustn't stop the repo's work that can still run) until ALONE_TICKETS different tickets have failed in a
// row: then it's the machine or the repo's step, the machine is ruled out for the repo, and one ticket tries each time
// its wait ends. A run that readies its checkout clears it; so does `radar machine recheck`.
import { type Db, event } from "../data/db.ts";
import { lastSetupFailure, repoRunsSince, setupFailingTickets, setupFailuresOf } from "../data/queries/machines.ts";
import * as repoHealth from "../data/tables/repo-health.ts";
import { local, nowMs } from "../lib/time.ts";

export type Health = { machine: string; repo: string; step: string; output: string; failures: number; at: number; retry_at: number };

const BASE_MS = 10 * 60_000;
const MAX_MS = 4 * 3_600_000;

/** On a repo's only machine, how many different tickets must fail a step in a row (no checkout readied between) before
 *  the machine is ruled out for the repo. */
export const ALONE_TICKETS = 3;

const backoff = (n: number) => Math.min(BASE_MS * 2 ** (Math.max(n, 1) - 1), MAX_MS);

/** Whom a failed step is blamed on, and when that is tried again: the ticket alone, or the machine for the repo.
 *  `spread`: it failed there for another ticket too, with no run readying a checkout since (the repo's step or the
 *  machine, not one branch). `stops`: the machine is ruled out and no other can take the repo's work, so the repo's
 *  work waits for the machine (the person's to fix). `first`: this failure ruled it out (it wasn't already).
 *  `ticketRetry`: when the ticket itself is tried again, so the machine's next try is another ticket's (one branch that
 *  can't ready a checkout never stands in for the machine every time). `tickets`: how many failed in a row. */
export type Blame = {
  on: "ticket" | "machine";
  retry: number;
  ticketRetry: number;
  spread: boolean;
  stops: boolean;
  first: boolean;
  tickets: number;
};

/** Records a failed step on a machine for `ticket`'s checkout of a repo (before its `setup_failed` event is written).
 *  `elsewhere`: another machine can take the repo's work. */
export function markUnhealthy(
  db: Db,
  machine: string,
  repo: string,
  step: string,
  output: string,
  ticket: string,
  elsewhere: boolean,
  now = nowMs(),
): Blame {
  const prior = repoHealth.get(db, { machine, repo });
  const ticketRetry = now + backoff(setupFailuresOf(db, ticket, now - 86_400_000) + 1);
  // A run that started before the machine was ruled out, failing while it waits: what it shows is already counted.
  if (prior && prior.retry_at > prior.at && prior.retry_at > now)
    return {
      on: "machine",
      retry: prior.retry_at,
      ticketRetry,
      spread: true,
      stops: !elsewhere,
      first: false,
      tickets: setupFailingTickets(db, machine, repo, ticket) + 1,
    };
  const failures = (prior?.failures ?? 0) + 1;
  const ruledOut = prior !== undefined && prior.retry_at > prior.at;
  const spread = prior !== undefined && (ruledOut || lastSetupFailure(db, machine, repo) !== ticket);
  // Called before this failure's event is written: it counts if its ticket isn't among those already failing.
  const tickets = setupFailingTickets(db, machine, repo, ticket) + 1;
  const alone = !elsewhere && spread && tickets >= ALONE_TICKETS;
  const machineAtFault = spread && (elsewhere || alone);
  // Alone, the failures count from the one that ruled it out: its first wait is BASE_MS, as with another machine.
  const counted = alone ? Math.max(failures - (ALONE_TICKETS - 1), 1) : failures;
  // The ticket's own failures over the last day set its wait, so a success elsewhere in between doesn't reset it.
  const retry = machineAtFault ? now + backoff(counted) : ticketRetry;
  repoHealth.insert(
    db,
    { machine, repo, step, output: output.slice(-8000), failures, at: now, retry_at: machineAtFault ? retry : now },
    { or: "replace" },
  );
  return {
    on: machineAtFault ? "machine" : "ticket",
    retry,
    ticketRetry,
    spread,
    stops: machineAtFault && !elsewhere,
    first: machineAtFault && !ruledOut,
    tickets,
  };
}

/** A run readied its checkout on this machine: the repo is healthy there again. */
export function markHealthy(db: Db, machine: string, repo: string): void {
  if (repoHealth.remove(db, { machine, repo })) event(db, `machine:${machine}`, "setup_recovered", null, { machine, repo });
}

/** Why a machine can't take a repo's work now, or null: its setup failed and it isn't time to try again, or it's
 *  that time and one of the repo's tickets is already trying (one at a time, until a checkout is readied). */
export function unhealthy(db: Db, machine: string, repo: string, now = nowMs()): string | null {
  const h = repoHealth.get(db, { machine, repo });
  if (!h || h.retry_at <= h.at) return null;
  if (h.retry_at > now)
    return `${repo}'s ${h.step} step failed on ${machine}; tried again after ${local(h.retry_at, "time")} (radar machine recheck ${machine})`;
  return repoRunsSince(db, machine, repo, h.retry_at) > 0
    ? `${repo}'s ${h.step} step failed on ${machine}; one ticket is trying it again first (radar machine recheck ${machine})`
    : null;
}

export function healthRows(db: Db): Health[] {
  return repoHealth.list(db, {}, { order: [["at", "desc"]] });
}

/** `radar machine recheck <name> [<repo>]`: try it again now. */
export function recheck(db: Db, actor: string, machine: string, repo?: string): number {
  const changes = repo ? repoHealth.remove(db, { machine, repo }) : repoHealth.removeWhere(db, { machine });
  if (changes) event(db, actor, "setup_recheck", null, { machine, ...(repo ? { repo } : {}) });
  return changes;
}
