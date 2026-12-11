// Holds (AGENTS.md, "Hold"): a usage limit (until it resets), a lost login, or a run of quick deaths. Read from the
// agent exits in the event log, so every reader sees the same hold.
import { type Actor, type Db, event } from "../data/db.ts";
import {
  agentExitsSince,
  claimedAndGoing,
  exitAccountsSince,
  lastAgentExit,
  lastHeldOn,
  lastLimitLiftedSeq,
  lastResumedSeq,
} from "../data/queries/conductor.ts";
import { nowMs } from "../lib/time.ts";
import { isAgentDown, isLoggedOut, isUsageLimit, resetTime } from "./down.ts";

// After CRASH_RUN quick deaths in a row the conductor starts no workers for HOLD_MS, then lets one through as a probe.
export const CRASH_RUN = 3;
export const HOLD_MS = 10 * 60_000;

/** How long a usage limit holds when its message gives no reset time (a spend cap, credits run out): at first. Each
 *  probe that meets it again doubles the hold, up to LIMIT_HOLD_MAX_MS, since only the person lifts such a limit
 *  (`radar resume <connection>` once they have). */
export const LIMIT_HOLD_MS = 30 * 60_000;
export const LIMIT_HOLD_MAX_MS = 8 * 60 * 60_000;
/** How long a lost login holds at most: each probe that finds it still lost doubles the hold from HOLD_MS, since only
 *  the person logs in again (and says so in their inbox, or with `radar resume <connection>`). */
export const LOGIN_HOLD_MAX_MS = 2 * 60 * 60_000;
/** How many of a connection's latest exits are read to find its run of unstated limits or lost logins. */
const STREAK = 50;

/** The hold after the newest of `exits` (newest first), all on one connection: `base`, doubled up to `max` for every
 *  exit in the run of exits matching `same` ending with it that came after the hold before it had ended (a probe). */
function backedOffMs(
  exits: { at: number; payload: unknown }[],
  same: (why: string | undefined, at: number) => boolean,
  base: number,
  max: number,
): number {
  const run: number[] = [];
  for (const e of exits) {
    if (!same((e.payload as { why?: string }).why, e.at)) break;
    run.unshift(e.at);
  }
  let hold = base;
  for (let i = 1; i < run.length; i++) if ((run[i] as number) >= (run[i - 1] as number) + hold) hold = Math.min(hold * 2, max);
  return hold;
}
const unstated = (why: string | undefined, at: number) => isUsageLimit(why) && resetTime(why as string, at) === null;
/** A usage-limit hold lets a probe through this often before the stated reset, since a limit can lift early. A probe
 *  into a limit still in force costs its ticket no attempt, and the hold goes on. */
export const LIMIT_PROBE_MS = 60 * 60_000;
/** A failed run shorter than this that spent nothing never got going (see the agent_exit event). */
export const QUICK_CRASH_MS = 20_000;

/** Whether the conductor is probing: the newest agent exit was a quick death or the agent down, and no worker started
 *  since has lasted past the quick-crash window. */
export function probing(db: Db, now = nowMs(), account?: string): boolean {
  const newest = lastAgentExit(db, account);
  const last = newest ? (newest.payload as { quick?: boolean; why?: string }) : null;
  if (!last || (last.quick !== true && !isAgentDown(last.why ?? ""))) return false;
  return !claimedAndGoing(db, (newest as { seq: number }).seq, now - QUICK_CRASH_MS, account);
}

/** Whether the newest agent exit on `account` and the one before it were both quick deaths, within two holds of each
 *  other: the connection failing, whatever the words. Such a death is the connection's (its hold), not its ticket's
 *  attempt; a lone quick death still costs one. Call after the newest exit is recorded. */
export function quickAgain(db: Db, account: string): boolean {
  const [newest, before] = agentExitsSince(db, 0, 2, account).map((r) => ({ at: r.at, quick: (r.payload as { quick?: boolean }).quick }));
  return !!newest?.quick && !!before?.quick && newest.at - before.at < 2 * HOLD_MS;
}

/** Whether new workers should wait: a usage limit (until it resets), or the last CRASH_RUN agent exits all quick
 *  crashes with the newest recent. The person or the lead ends a hold early with `radar resume`. */
export function agentsFailing(
  db: Db,
  now: number,
  account?: string,
): { since: number; until: number; resets?: number; why: string; kind: "limit" | "login" | "crash" } | null {
  // `radar resume` ends every hold; a `limit_lifted` ends that connection's (src/conductor/limit-check.ts).
  const resumed = Math.max(lastResumedSeq(db) ?? 0, account === undefined ? 0 : (lastLimitLiftedSeq(db, account) ?? 0));
  const last = agentExitsSince(db, resumed, CRASH_RUN, account).map((r) => ({
    at: r.at,
    ...(r.payload as { quick?: boolean; why?: string }),
  }));
  const newest = last[0];
  if (!newest) return null;
  // A limit or a lost login holds however long the run lasted.
  if (isUsageLimit(newest.why)) {
    const stated = resetTime(newest.why as string, newest.at);
    if (stated === null) {
      const until = newest.at + backedOffMs(agentExitsSince(db, resumed, STREAK, account), unstated, LIMIT_HOLD_MS, LIMIT_HOLD_MAX_MS);
      return until > now ? { since: newest.at, until, why: newest.why as string, kind: "limit" } : null;
    }
    const resets = Math.max(stated, newest.at + 60_000);
    const until = Math.min(resets, newest.at + LIMIT_PROBE_MS);
    return until > now ? { since: newest.at, until, resets, why: newest.why as string, kind: "limit" } : null;
  }
  // Logged out: one death is enough. Hold, then probe in case the person logged in without saying so; each probe that
  // finds it still logged out doubles the hold.
  if (isLoggedOut(newest.why)) {
    const until =
      newest.at + backedOffMs(agentExitsSince(db, resumed, STREAK, account), (why) => isLoggedOut(why), HOLD_MS, LOGIN_HOLD_MAX_MS);
    return until > now ? { since: newest.at, until, why: newest.why as string, kind: "login" } : null;
  }
  if (!newest.quick) return null;
  if (last.length < CRASH_RUN || !last.every((x) => x.quick) || now - newest.at >= HOLD_MS) return null;
  return { since: newest.at, until: newest.at + HOLD_MS, why: last.find((x) => x.why)?.why ?? "no reason given", kind: "crash" };
}

export type Hold = NonNullable<ReturnType<typeof agentsFailing>>;

/** Ends the hold on one connection now (`radar resume <connection>`, or the person saying they logged in): a
 *  `limit_lifted`, which agentsFailing reads like a passing limit check. */
export function liftHold(db: Db, actor: Actor, account: string, why: string, was?: string): void {
  event(db, actor, "limit_lifted", null, { account, why, ...(was ? { was } : {}) });
}

/** Whether a hold on `account` of `kind` carries on one already in force (recorded, not yet over, not ended by a
 *  resume or a lifted limit): another worker meeting the same limit extends the hold, and isn't news. */
export function holdContinues(db: Db, account: string, kind: Hold["kind"], now: number): boolean {
  const prev = lastHeldOn(db, account);
  if (!prev || prev.payload.kind !== kind || Number(prev.payload.until) <= now) return false;
  return prev.seq > Math.max(lastResumedSeq(db) ?? 0, lastLimitLiftedSeq(db, account) ?? 0);
}

/** Every connection held now, among `accounts` and those any agent stopped on lately, each with its hold. */
export function heldConnections(db: Db, now: number, accounts: string[] = []): ({ account: string } & Hold)[] {
  const all = new Set([...accounts, ...exitAccountsSince(db, now - LIMIT_HOLD_MAX_MS)]);
  return [...all].flatMap((account) => {
    const h = agentsFailing(db, now, account);
    return h ? [{ account, ...h }] : [];
  });
}
