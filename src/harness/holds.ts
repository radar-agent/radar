// Holds: the conductor starting no workers on a connection because the agent there is down or failing (AGENTS.md,
// "Hold"): a usage limit (until it resets), a lost login, or a run of quick deaths. Read from the agent exits in the event
// log, so the conductor, runRole and the gate (one-shots), the Models page, the lead's briefing and the invariants all
// see the same hold (src/conductor/conductor.ts re-exports these).
import type { Db } from "../data/db.ts";
import { agentExitsSince, claimedAndGoing, lastAgentExit, lastLimitLiftedSeq, lastResumedSeq } from "../data/queries/conductor.ts";
import { nowMs } from "../lib/time.ts";
import { isAgentDown, isLoggedOut, isUsageLimit, resetTime } from "./down.ts";

// When the agent itself is failing (a usage limit, an outage, a login gone), every worker dies within seconds at no
// cost, and each such death spends one of a ticket's attempts: on 2026-11-27 one bad few minutes parked 32 tickets.
// After CRASH_RUN of those in a row the conductor stops starting workers for HOLD_MS, then lets one through as a try.
export const CRASH_RUN = 3;
export const HOLD_MS = 10 * 60_000;

/** A usage limit needs no pattern: one says so, and usually when it resets. Without a time, wait this long, then try. */
export const LIMIT_HOLD_MS = 30 * 60_000;
/** A usage-limit hold lets one worker try this often before the stated reset: a limit can lift early (more usage
 *  bought, a plan changed, the week reset by hand). A probe into a limit still in force dies in a second, costs its
 *  ticket no attempt, and the hold goes on (2026-11-30: a weekly limit held everything for days after it was reset). */
export const LIMIT_PROBE_MS = 60 * 60_000;
/** A failed run shorter than this that spent nothing never got going (see the agent_exit event). */
export const QUICK_CRASH_MS = 20_000;

/** After a hold ends (or is ended with radar resume), one worker goes first: while the newest agent exit was a quick
 *  crash and no worker started since has lasted past the quick-crash window, the agent may still be down. */
export function probing(db: Db, now = nowMs(), account?: string): boolean {
  const newest = lastAgentExit(db, account);
  const last = newest ? (newest.payload as { quick?: boolean; why?: string }) : null;
  // After a quick death, or the agent being down however long it ran: one worker goes first.
  if (!last || (last.quick !== true && !isAgentDown(last.why ?? ""))) return false;
  return !claimedAndGoing(db, (newest as { seq: number }).seq, now - QUICK_CRASH_MS, account);
}

/** Whether new workers should wait: a usage limit (until it resets), or the last CRASH_RUN agent exits all quick
 *  crashes with the newest recent. The person or the lead ends a hold early with `radar resume`. */
export function agentsFailing(
  db: Db,
  now: number,
  account?: string,
): { since: number; until: number; resets?: number; why: string; kind: "limit" | "login" | "crash" } | null {
  // `radar resume` ends every hold; a `limit_lifted` (a limit check that went through, or `radar resume <connection>`)
  // ends that connection's (src/conductor/limit-check.ts).
  const resumed = Math.max(lastResumedSeq(db) ?? 0, account === undefined ? 0 : (lastLimitLiftedSeq(db, account) ?? 0));
  const last = agentExitsSince(db, resumed, CRASH_RUN, account).map((r) => ({
    at: r.at,
    ...(r.payload as { quick?: boolean; why?: string }),
  }));
  const newest = last[0];
  if (!newest) return null;
  // A limit or a lost login says so, however long the run lasted: a worker that hit the limit twenty minutes in is as
  // sure a sign as one that died in a second (2026-11-27: one such lifted a hold and three workers started into it).
  if (isUsageLimit(newest.why)) {
    const resets = Math.max(resetTime(newest.why as string, newest.at) ?? newest.at + LIMIT_HOLD_MS, newest.at + 60_000);
    const until = Math.min(resets, newest.at + LIMIT_PROBE_MS);
    return until > now ? { since: newest.at, until, resets, why: newest.why as string, kind: "limit" } : null;
  }
  // Logged out: one death says so. Hold, then let one through (the person may have logged in meanwhile).
  if (isLoggedOut(newest.why))
    return now - newest.at < HOLD_MS ? { since: newest.at, until: newest.at + HOLD_MS, why: newest.why as string, kind: "login" } : null;
  if (!newest.quick) return null;
  if (last.length < CRASH_RUN || !last.every((x) => x.quick) || now - newest.at >= HOLD_MS) return null;
  return { since: newest.at, until: newest.at + HOLD_MS, why: last.find((x) => x.why)?.why ?? "no reason given", kind: "crash" };
}
