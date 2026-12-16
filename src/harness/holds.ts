// Holds (AGENTS.md, "Hold"): a usage limit (until it resets), a lost login, or a run of quick deaths. Read from the
// agent exits in the event log, so every reader sees the same hold. A hold is on a connection, or on one model of it
// when the limit is that model's own (isModelLimit): `routeHold` says whether a configuration is held, and is what
// everything that starts an agent asks.
//
// What shows a connection (or a model) works again is a run that started after it failed and got going. The exit of a
// run that began before the failure says nothing about after it, so it neither ends a hold nor a probe.
import { type Actor, type Db, event } from "../data/db.ts";
import {
  agentExitsSince,
  exitAccountsSince,
  exitRoutesSince,
  lastHeldOn,
  lastLimitLiftedSeq,
  lastResumedSeq,
  runsClaimedSince,
} from "../data/queries/conductor.ts";
import { parseRoute, type Route } from "../lib/config-sections.ts";
import { nowMs } from "../lib/time.ts";
import { isAgentDown, isLoggedOut, isModelLimit, isUsageLimit, resetTime } from "./down.ts";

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
/** A usage-limit hold lets a probe through this often before the stated reset, since a limit can lift early. A probe
 *  into a limit still in force costs its ticket no attempt, and the hold goes on. */
export const LIMIT_PROBE_MS = 60 * 60_000;
/** A failed run shorter than this that spent nothing never got going (see the agent_exit event). */
export const QUICK_CRASH_MS = 20_000;

/** What a hold is on: a connection (`harness/connection`), or one model of it. */
export type Scope = { account: string; model?: string | null };
/** How a scope is written: `claude/subscription`, or `grok/cursor/grok-4.7` for a model's own hold. */
export const scopeText = (s: { account: string; model?: string | null }) => (s.model ? `${s.account}/${s.model}` : s.account);

/** The model a recorded route names (`harness/connection/model@effort`), or null. */
export function modelOfRoute(route: unknown): string | null {
  if (typeof route !== "string" || !route) return null;
  try {
    return parseRoute(route).model ?? null;
  } catch {
    return null;
  }
}

/** An agent exit as holds read it. A failure: a quick death, the agent down, or a lead that stalled. */
type Exit = { seq: number; at: number; start: number; quick: boolean; why: string | undefined; failure: boolean };

/** The agent exits after event `after` that speak to `scope` (every connection when it names none), newest first. A
 *  model's own limit speaks only to that model, and on a model only its own limits and its runs count. An exit that
 *  isn't a failure, of a run that started before a failure in the list, is left out: it says nothing about after. */
function exitsOn(db: Db, scope: Partial<Scope>, after: number, limit: number): Exit[] {
  const all = agentExitsSince(db, after, limit, scope.account, scope.model).map((r) => {
    const p = r.payload as { quick?: boolean; why?: string; ms?: number; stalled?: boolean };
    const quick = p.quick === true;
    const failure = quick || isAgentDown(p.why) || p.stalled === true;
    return { seq: r.seq, at: r.at, start: r.at - (Number(p.ms) || 0), quick, why: p.why, failure, mine: isModelLimit(p.why) };
  });
  const scoped = all.filter((e) => (scope.model ? e.mine || !e.failure : !e.mine));
  return scoped.filter((e) => e.failure || !scoped.some((f) => f.failure && f.seq < e.seq && f.at > e.start)).map(({ mine: _, ...e }) => e);
}

/** The seq after which exits on `scope` still count: the last `radar resume`, or a limit lifted for it. */
function liftedSeq(db: Db, scope: Partial<Scope>): number {
  return Math.max(lastResumedSeq(db) ?? 0, scope.account === undefined ? 0 : (lastLimitLiftedSeq(db, scope.account, scope.model) ?? 0));
}

/** The hold after the newest of `exits` (newest first), all on one scope: `base`, doubled up to `max` for every exit in
 *  the run of exits matching `same` ending with it that came after the hold before it had ended (a probe). */
function backedOffMs(exits: Exit[], same: (why: string | undefined, at: number) => boolean, base: number, max: number): number {
  const run: number[] = [];
  for (const e of exits) {
    if (!same(e.why, e.at)) break;
    run.unshift(e.at);
  }
  let hold = base;
  for (let i = 1; i < run.length; i++) if ((run[i] as number) >= (run[i - 1] as number) + hold) hold = Math.min(hold * 2, max);
  return hold;
}
const unstated = (why: string | undefined, at: number) => isUsageLimit(why) && resetTime(why as string, at) === null;

export type Hold = { since: number; until: number; resets?: number; why: string; kind: "limit" | "login" | "crash"; model?: string };

/** Whether new workers on `account` (every connection when none; its `model` alone when given) should wait: a usage
 *  limit (until it resets), a lost login, or the last CRASH_RUN agent exits all quick deaths with the newest recent.
 *  The person or the lead ends a hold early with `radar resume`. A model is held only for its own limit; anything else
 *  that stops it holds its connection. */
export function agentsFailing(db: Db, now: number, account?: string, model?: string | null): Hold | null {
  const scope = { account, model: account === undefined ? null : (model ?? null) };
  const exits = exitsOn(db, scope, liftedSeq(db, scope), STREAK);
  const last = exits.slice(0, CRASH_RUN);
  const newest = last[0];
  if (!newest) return null;
  const on = scope.model ? { model: scope.model } : {};
  // A limit or a lost login holds however long the run lasted.
  if (isUsageLimit(newest.why)) {
    const stated = resetTime(newest.why as string, newest.at);
    if (stated === null) {
      const until = newest.at + backedOffMs(exits, unstated, LIMIT_HOLD_MS, LIMIT_HOLD_MAX_MS);
      return until > now ? { since: newest.at, until, why: newest.why as string, kind: "limit", ...on } : null;
    }
    const resets = Math.max(stated, newest.at + 60_000);
    const until = Math.min(resets, newest.at + LIMIT_PROBE_MS);
    return until > now ? { since: newest.at, until, resets, why: newest.why as string, kind: "limit", ...on } : null;
  }
  // Logged out: one death is enough. Hold, then probe in case the person logged in without saying so; each probe that
  // finds it still logged out doubles the hold.
  if (isLoggedOut(newest.why)) {
    const until = newest.at + backedOffMs(exits, (why) => isLoggedOut(why), HOLD_MS, LOGIN_HOLD_MAX_MS);
    return until > now ? { since: newest.at, until, why: newest.why as string, kind: "login" } : null;
  }
  if (!newest.quick) return null;
  if (last.length < CRASH_RUN || !last.every((x) => x.quick) || now - newest.at >= HOLD_MS) return null;
  return { since: newest.at, until: newest.at + HOLD_MS, why: last.find((x) => x.why)?.why ?? "no reason given", kind: "crash" };
}

/** The hold a configuration is under now: its connection's, else its model's own on that connection; null when it may
 *  start. The one answer to "is this held" that every path starting an agent asks. */
export function routeHold(db: Db, now: number, r: Pick<Route, "harness" | "connection" | "model">): ({ account: string } & Hold) | null {
  const account = `${r.harness}/${r.connection ?? "default"}`;
  const h = agentsFailing(db, now, account) ?? (r.model ? agentsFailing(db, now, account, r.model) : null);
  return h ? { account, ...h } : null;
}

/** Whether a run (a claim, with the connection and configuration it started on) is on `scope`. */
const runOn = (scope: Scope, run: { account: string | null; route: string | null }) =>
  run.account === scope.account && (!scope.model || modelOfRoute(run.route) === scope.model);

/** The newest failure on `scope` that nothing has shown over yet (no run on it started since has lasted past
 *  QUICK_CRASH_MS, and no run that started since ended well), or null. A lifted hold still leaves it to show. */
export function unproven(db: Db, now: number, scope: Scope): { seq: number; at: number; why: string | undefined } | null {
  const newest = exitsOn(db, scope, 0, STREAK)[0];
  if (!newest?.failure) return null;
  const going = runsClaimedSince(db, newest.seq).some((r) => runOn(scope, r) && r.at <= now - QUICK_CRASH_MS);
  return going ? null : { seq: newest.seq, at: newest.at, why: newest.why };
}

/** Where the probe after a hold or a quick death on `scope` stands: null when nothing needs showing; "first" when one
 *  worker may go first; "waiting" while that one is under way and hasn't yet lasted past QUICK_CRASH_MS. */
export function probeState(db: Db, now: number, scope: Scope): "first" | "waiting" | null {
  const f = unproven(db, now, scope);
  if (!f) return null;
  return runsClaimedSince(db, f.seq).some((r) => runOn(scope, r)) ? "waiting" : "first";
}

/** Whether a probe is due on `account` (or its `model`; every connection when none): its newest agent exit that says
 *  anything was a quick death or the agent down, and no run started since has lasted past the quick-crash window. */
export function probing(db: Db, now = nowMs(), account?: string, model?: string | null): boolean {
  if (account !== undefined) return unproven(db, now, { account, model: model ?? null }) !== null;
  const newest = exitsOn(db, {}, 0, STREAK)[0];
  return !!newest?.failure && !runsClaimedSince(db, newest.seq).some((r) => r.at <= now - QUICK_CRASH_MS);
}

/** Whether the newest agent exit on `account` and the one before it were both quick deaths, within two holds of each
 *  other: the connection failing, whatever the words. Such a death is the connection's (its hold), not its ticket's
 *  attempt; a lone quick death still costs one. Call after the newest exit is recorded. */
export function quickAgain(db: Db, account: string): boolean {
  const [newest, before] = agentExitsSince(db, 0, 2, account).map((r) => ({ at: r.at, quick: (r.payload as { quick?: boolean }).quick }));
  return !!newest?.quick && !!before?.quick && newest.at - before.at < 2 * HOLD_MS;
}

/** Ends the hold on a connection now, or on one model of it (`radar resume <connection>[/<model>]`, or the person
 *  saying they logged in): a `limit_lifted`, which agentsFailing reads like a passing limit check. One on the
 *  connection ends its models' holds too. */
export function liftHold(db: Db, actor: Actor, account: string, why: string, was?: string, model?: string | null): void {
  event(db, actor, "limit_lifted", null, { account, ...(model ? { model } : {}), why, ...(was ? { was } : {}) });
}

/** Whether a hold on `scope` of `kind` carries on one already in force (recorded, not yet over, not ended by a resume or
 *  a lifted limit): another worker meeting the same limit extends the hold, and isn't news. */
export function holdContinues(db: Db, scope: Scope, kind: Hold["kind"], now: number): boolean {
  const prev = lastHeldOn(db, scope.account, scope.model);
  if (!prev || prev.payload.kind !== kind || Number(prev.payload.until) <= now) return false;
  return prev.seq > liftedSeq(db, scope);
}

/** Every hold now, among `accounts` and the connections any agent stopped on lately: each connection's, and, on a
 *  connection not held itself, each of its models' own. */
export function heldNow(db: Db, now: number, accounts: string[] = []): ({ account: string } & Hold)[] {
  const since = now - LIMIT_HOLD_MAX_MS;
  const all = new Set([...accounts, ...exitAccountsSince(db, since)]);
  return [...all].flatMap((account) => {
    const h = agentsFailing(db, now, account);
    if (h) return [{ account, ...h }];
    const models = new Set(
      exitRoutesSince(db, account, since)
        .filter((x) => isModelLimit(x.why))
        .map((x) => modelOfRoute(x.route))
        .filter((m): m is string => !!m),
    );
    return [...models].flatMap((model) => {
      const m = agentsFailing(db, now, account, model);
      return m ? [{ account, ...m }] : [];
    });
  });
}
