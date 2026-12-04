// `radar lead`: talking with Radar. Each conversation is recorded (which harness, which conversation, the prompt Radar
// compiled for it), the last one is picked back up, and a conversation keeps going across the lead's configurations:
//   - when its connection stops (a usage limit or a lost login in its session log, or a spending cap set to hold), the
//     session ends and a new one opens on the lead's next configuration with what was said (src/lead/fallback.ts);
//   - while it runs on a configuration that isn't the first it could use, it looks every LEAD_RETURN_POLL_MS for a
//     better one that's usable again, with proof the limit is gone (a `limit_lifted` since the stop, or a limit check
//     of its own that goes through: the lead is never the probe). At a quiet moment (its tab idle, the screen still for
//     LEAD_QUIET_MS, nothing typed in the input box) it goes back, into the conversation it had there, carrying what
//     happened meanwhile (2026-12-04: a lead stayed on its fallback for over half an hour after the reset, until the
//     person restarted it by hand);
//   - when it stops answering, whatever its harness says or doesn't: a message reached it (src/lead/pulse.ts) and for
//     LEAD_STALL_MS since it has called no tool, ended no turn, and its tab has sat quiet. Where its harness has a limit
//     check, one that doesn't go through proves the connection down; one that does means it's only slow, and it stays.
//     A harness with no check moves on the silence alone, and goes back no sooner than LIMIT_HOLD_MS later;
//   - every session opens with a short first message, so the lead starts driving rather than waiting for something to
//     land in its input box: typed into its tab through deliverToLead (src/lead/deliver.ts), or, outside Herdr, given
//     to the harness as its opening prompt.

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { dirname } from "node:path";
import { checkLimit } from "../conductor/limit-check.ts";
import { event } from "../data/db.ts";
import { lastAgentExit, lastLimitLiftedSeq, lastResumedSeq } from "../data/queries/conductor.ts";
import { leadActionsSince } from "../data/queries/lead.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import { budgetHold } from "../harness/catalog.ts";
import { isAgentDown } from "../harness/down.ts";
import { agentsFailing, LIMIT_HOLD_MS } from "../harness/holds.ts";
import { adapterOf, harnessLabel, installed } from "../harness/registry.ts";
import { accountOf, type Route, routesFor, routeText } from "../harness/routes.ts";
import { Herdr, herdrRunning } from "../herdr/client.ts";
import { HerdrWakeIO } from "../herdr/wake-io.ts";
import { type Config, loadConfig } from "../lib/config.ts";
import { local, nowMs } from "../lib/time.ts";
import { loadRole } from "../roles/roles.ts";
import { recordContext, usageTags } from "../usage/ledger.ts";
import { type Attended, type AttendedCtx, AttendedError, attendedCommand, attendedRoute, resumable, transcriptOf } from "./attended.ts";
import { DeliverState, deliverToLead, type LeadIO, OWN_TAG, tuiOf } from "./deliver.ts";
import { downIn, newestSession, sessionFile, summarize, type Tail, watchSession } from "./fallback.ts";
import { leadPulse } from "./pulse.ts";

/** How often a lead on a fallback looks for its better configuration. */
export const LEAD_RETURN_POLL_MS = 5 * 60_000;
/** How long a message may wait with no sign of the lead's model working (no tool call, no turn ended, its tab quiet)
 *  before its connection is checked. */
export const LEAD_STALL_MS = 5 * 60_000;
/** How long its tab must sit still before it switches back. */
export const LEAD_QUIET_MS = 30_000;
/** How long a session's first message keeps trying to go in. */
export const LEAD_FIRST_MS = 5 * 60_000;
/** How often `radar lead` looks at its session. */
const STEP_MS = 2_000;
/** Why a lead goes back: recorded on its `lead_switched`. */
export const RETURN_WHY = "preferred configuration available again";
/** The first message of every session. */
export const FIRST_MESSAGE =
  "[radar] New session: read your briefing and `radar events`, then drive what needs you; if nothing does, say so in one line and wait.";
/** The carry-over's budget, in characters (it's typed into the tab, so it stays short). */
const CARRY_CHARS = 3_000;

/** The lead conversation to resume: the one Radar last started on `harness`, else (the first time) the one Herdr says
 * is running in the radar tab; only while its transcript exists and it's under a week old. */
async function leadSession(c: AttendedCtx, harness: string): Promise<string | null> {
  let id: string | null = null;
  for (const r of jobRuns.list(c.db, { job: "lead-session" }, { order: [["at", "desc"]], limit: 50 })) {
    try {
      const n = JSON.parse(r.note as string) as { id?: string; harness?: string };
      // Before the harness was recorded, every conversation was Claude Code's.
      if ((n.harness ?? "claude") === harness && n.id) {
        id = n.id;
        break;
      }
    } catch {}
  }
  if (!id && herdrRunning()) {
    try {
      const herdr = new Herdr();
      const ws = (await herdr.workspaces()).find((w) => w.label === c.cfg.workspace);
      const tab = ws ? (await herdr.tabs(ws.workspace_id)).find((t) => t.label === "radar") : undefined;
      const panes = ws
        ? await herdr.request<{ panes: { tab_id: string; agent_session?: { agent?: string; value?: string } }[] }>("pane.list", {
            workspace_id: ws.workspace_id,
          })
        : null;
      const s = panes?.panes.find((p) => p.tab_id === tab?.tab_id)?.agent_session;
      if (s?.agent === harness && s.value) id = s.value;
    } catch {}
  }
  // Herdr forgets a pane's session once its agent exits: then the newest conversation started in Radar's home.
  if (!id) id = newestSession(c, harness);
  if (!id) return null;
  const file = transcriptOf(c, harness, id);
  return file && nowMs() - statSync(file).mtimeMs < 7 * 86_400_000 ? id : null;
}

/** Talk with Radar. It picks up the last conversation (with today's instructions and briefing) unless that's over a
 * week old or you ask for a fresh one, or the one named. Only a harness whose adapter supports resuming can (Claude
 * Code today); the others start fresh. Returns when you leave it. */
export async function talkWithLead(c: AttendedCtx, o: { fresh: boolean; resume?: string }): Promise<number> {
  const harness = attendedRoute(c, "lead").h.name;
  const resumes = resumable(harness);
  const named = o.resume;
  if (named && !resumes)
    throw new AttendedError(
      `the lead runs on ${harnessLabel(harness)}, which can't pick a conversation back up (radar lead starts a new one)`,
    );
  if (named && !transcriptOf(c, harness, named)) {
    const where = sessionFile(harness, c.home.root, named);
    throw new AttendedError(`no lead conversation ${named}${where ? ` (its transcript isn't in ${dirname(where)})` : ""}`);
  }
  const prev = resumes ? (named ?? (o.fresh ? null : await leadSession(c, harness))) : null;
  const session = resumes ? { id: prev ?? randomUUID(), resume: Boolean(prev) } : undefined;
  if (prev) process.stderr.write(`Picking up the last conversation (radar lead --fresh starts a new one).\n`);
  const code = await runLeadSessions(c, session);
  // The end of a conversation is "when you last talked": the next one starts with what happened since.
  jobRuns.insert(c.db, { job: "lead", at: nowMs(), status: "ok", note: "session ended" });
  return code;
}

/** Records a conversation of Radar's as it starts or resumes, on every start (the first, a fallback, a switch), with
 *  what it runs on and the prompt Radar compiled for it: the `lead-session` note (its id, harness and configuration)
 *  that the conductor folds it into the usage ledger by (src/usage/lead.ts) and `radar lead` resumes the last of, and
 *  its starting context by section. The note goes first and alone, so a failed context write can't lose it. */
export function recordLeadStart(
  c: Pick<AttendedCtx, "db" | "log">,
  sess: { id: string; resume: boolean },
  o: { harness: string; route: Route | null; sections: { name: string; tokens: number; items?: number }[] },
  at = nowMs(),
): void {
  try {
    jobRuns.insert(c.db, {
      job: "lead-session",
      at,
      status: "ok",
      note: JSON.stringify({ id: sess.id, resumed: sess.resume, harness: o.harness, route: o.route ? routeText(o.route) : null }),
    });
  } catch (e) {
    c.log.warn("usage.ledger", `couldn't record the lead session's start: ${(e as Error).message}`);
    return;
  }
  try {
    recordContext(
      c.db,
      null,
      null,
      o.sections,
      usageTags(c.db, null, null, { role: "lead", route: o.route, machine: "local", harness: o.harness, lead: true }),
      at,
      sess.id,
    );
  } catch (e) {
    c.log.warn("usage.ledger", `couldn't record the lead session's starting context: ${(e as Error).message}`);
  }
}

/** A running agent, as the lead's sessions see it: tests pass a fake. */
export type LeadChild = { kill(): void; exited: Promise<number> };

/** What the lead's sessions reach outside Radar's records: production's in runLeadSessions, fakes in tests. */
export type LeadDeps = {
  /** Starts the harness in this terminal. */
  spawn(argv: string[], env: Record<string, string>, cwd: string): LeadChild;
  /** The lead's own tab (Herdr), to type its first message into and to see when it's quiet; null outside Herdr. */
  io: LeadIO | null;
  /** Checks `account`'s usage limit with its smallest request (src/conductor/limit-check.ts, which records
   *  `limit_lifted` when it goes through); null when no check can run now. */
  checkLimit(account: string): Promise<boolean> | null;
  /** A line for the person, between sessions. */
  say(line: string): void;
  /** The settings as they are now (the person may change the lead's routes while it runs). */
  config?(): Config;
  /** Puts the terminal right after a harness exits. */
  sane?(): void;
  /** How deliveries wait to confirm (tests pass one that doesn't). */
  pause?(ms: number): Promise<void>;
};

type Session = { id: string; resume: boolean };
type Live = {
  picked: Attended;
  sess: Session;
  child: LeadChild;
  since: number;
  tail: Tail;
  code: number | null;
  /** The first message, until it's in (typed sessions only). */
  first: { text: string; via: "first" | "switch"; tries: number } | null;
  state: DeliverState;
  quiet: { screen: string | null; since: number };
};
type Switched = { from: Attended; why: string; carry: string; back: boolean };

/** The lead's conversation, kept going across its configurations. One per `radar lead`; `step()` runs every couple of
 *  seconds (runLeadSessions), and returns the exit code once the person leaves. */
export class LeadSessions {
  private live: Live | null = null;
  /** The conversation each harness last had in this run: going back resumes it. */
  private readonly convs = new Map<string, string>();
  private stopping: { kind: "down"; why: string; stalled?: boolean } | { kind: "return"; to: Attended } | null = null;
  /** The check of a session that stopped answering: for the message it's sitting on (asked), and its result. */
  private stall: { asked: number; done?: boolean } | null = null;
  private lastPoll = 0;
  private returnTo: Attended | null = null;
  private check: { to: Attended; done?: boolean } | null = null;
  private readonly c: AttendedCtx;
  private readonly deps: LeadDeps;
  constructor(c: AttendedCtx, deps: LeadDeps) {
    this.c = c;
    this.deps = deps;
  }

  private ctx(): AttendedCtx {
    let cfg = this.c.cfg;
    try {
      cfg = this.deps.config?.() ?? cfg;
    } catch {}
    return { ...this.c, cfg };
  }

  /** The session running now (tests). */
  get current(): { label: string; harness: string; id: string; resumed: boolean } | null {
    const l = this.live;
    return l ? { label: l.picked.label, harness: l.picked.h.name, id: l.sess.id, resumed: l.sess.resume } : null;
  }

  /** Opens the first session: on the lead's first runnable configuration, in `first` when given. */
  start(first?: Session): void {
    this.open(attendedRoute(this.ctx(), "lead"), first, null);
  }

  /** Waits until the next step is due, or the agent exits. */
  async idle(ms = STEP_MS): Promise<void> {
    const exited = this.live?.child.exited;
    await Promise.race([new Promise((r) => setTimeout(r, ms)), ...(exited ? [exited] : [])]);
  }

  private open(picked: Attended, session: Session | undefined, switched: Switched | null): void {
    const h = picked.h.name;
    const prev = this.convs.get(h);
    const sess =
      session ?? (prev && resumable(h) && transcriptOf(this.c, h, prev) ? { id: prev, resume: true } : { id: randomUUID(), resume: false });
    const text = switched ? switchText(picked, switched) : FIRST_MESSAGE;
    const typed = Boolean(this.deps.io);
    // Typed into its tab once it's up; outside Herdr, the harness takes it as its opening prompt.
    const { argv, env, tokens, sections } = attendedCommand(this.ctx(), "lead", picked, { task: typed ? "" : text, session: sess });
    const route = picked.route ? routeText(picked.route) : null;
    // Each conversation Radar starts or resumes, with what it runs on and the prompt Radar compiled for it: the
    // conductor folds it into the usage ledger as it goes (src/usage/lead.ts), and `radar lead` resumes the last one.
    recordLeadStart(this.c, sess, { harness: h, route: picked.route ?? null, sections });
    this.c.log.info(
      "lead.start",
      `lead session on ${picked.label} (${tokens} tokens of starting context), ${sess.resume ? "resuming" : "new"} conversation ${sess.id}`,
    );
    const since = nowMs();
    // Which harness and conversation this is, for the web UI's Radar panel to read (src/lead/chat.ts leadSession).
    jobRuns.insert(this.c.db, {
      job: "lead-started",
      at: since,
      status: "ok",
      note: JSON.stringify({ harness: h, id: sess.id, since, route }),
    });
    const child = this.deps.spawn(argv, env, this.c.home.root);
    const tail = watchSession(h, this.c.home.root, sess.id, since);
    if (sess.resume) tail.read(); // what was said before this session isn't news
    this.convs.set(h, sess.id);
    const live: Live = {
      picked,
      sess,
      child,
      since,
      tail,
      code: null,
      first: typed ? { text, via: switched ? "switch" : "first", tries: 0 } : null,
      state: new DeliverState(),
      quiet: { screen: null, since },
    };
    child.exited.then((n) => {
      live.code = n;
    });
    if (!typed)
      event(this.c.db, "radar", "lead_message", null, {
        outcome: "delivered",
        via: switched ? "switch" : "first",
        text,
        how: "the harness's opening prompt",
      });
    this.live = live;
    this.stopping = null;
    this.lastPoll = since;
    this.returnTo = null;
    this.check = null;
    this.stall = null;
  }

  /** One look at the session: a stop, the first message, a way back. Returns the exit code once the person left. */
  async step(now = nowMs()): Promise<number | null> {
    const live = this.live;
    if (!live) return 0;
    if (live.code !== null) return this.exited(live);
    if (this.stopping) return null; // waiting for it to exit
    let why =
      downIn(live.tail.read(), live.picked.h.name) ??
      (live.picked.route ? (budgetHold(this.c.db, this.ctx().cfg, accountOf(live.picked.route))?.why ?? null) : null);
    // Whatever its harness writes (or doesn't) when a limit stops it: once its connection is held at a limit or a lost
    // login (a worker on it said so, on any harness), the lead moves at its next quiet moment, never mid-turn or over
    // the person's draft. Holds belong to the connection, so this works for every adapter, whatever its words.
    if (!why && live.picked.route && this.deps.io) {
      const held = agentsFailing(this.c.db, now, accountOf(live.picked.route));
      if (held && held.kind !== "crash" && (await this.quiet(live, now))) why = held.why;
    }
    // Whatever anyone's words: it has stopped answering.
    let stalled = false;
    if (!why) {
      why = await this.stalled(live, now);
      stalled = why !== null;
    }
    if (why) {
      this.stopping = { kind: "down", why, ...(stalled ? { stalled } : {}) };
      live.child.kill();
      return null;
    }
    if (live.first && this.deps.io) await this.sendFirst(live, now);
    else await this.maybeReturn(live, now);
    return null;
  }

  private async sendFirst(live: Live, now: number): Promise<void> {
    const f = live.first;
    if (!f || !this.deps.io) return;
    if (now - live.since > LEAD_FIRST_MS) {
      event(this.c.db, "radar", "lead_message", null, {
        outcome: "failed",
        via: f.via,
        text: f.text,
        why: `it couldn't go in within ${LEAD_FIRST_MS / 60_000} minutes`,
      });
      live.first = null;
      return;
    }
    const d = await deliverToLead(this.deps.io, f.text, {
      db: this.c.db,
      actor: "radar",
      via: f.via,
      harness: live.picked.h.name,
      state: live.state,
      allowUnknown: true,
      ...(this.deps.pause ? { pause: this.deps.pause } : {}),
    });
    if (d.outcome === "delivered" || (d.outcome === "failed" && ++f.tries >= 3)) live.first = null;
  }

  /** The agent exited: the person left, or Radar stopped it to switch. */
  private exited(live: Live): number | null {
    const stop = this.stopping;
    if (stop?.kind === "return") {
      this.deps.sane?.();
      const carry = carryFrom(this.c, live);
      this.deps.say(`\n[radar] Back on ${stop.to.label} (${RETURN_WHY}), picking up the conversation you had there.\n\n`);
      this.open(stop.to, undefined, { from: live.picked, why: RETURN_WHY, carry, back: true });
      return null;
    }
    // A harness that quits on a limit or a lost login (rather than saying so and waiting) still switches: its log is
    // read once more as the session ends.
    const down = stop?.kind === "down" ? stop.why : downIn(live.tail.read(), live.picked.h.name);
    if (!down) return live.code ?? 0;
    this.deps.sane?.();
    const picked = live.picked;
    // Held for everyone: workers on the same connection stop starting too.
    if (picked.route)
      event(this.c.db, "agent:lead", "agent_exit", null, {
        code: 1,
        ms: 0,
        usd: 0,
        quick: false,
        why: down,
        account: accountOf(picked.route),
        route: routeText(picked.route),
        lead: true,
        ...(stop?.kind === "down" && stop.stalled ? { stalled: true } : {}),
      });
    const next = attendedRoute(
      this.ctx(),
      "lead",
      stop?.kind === "down" && stop.stalled && picked.route ? { avoid: accountOf(picked.route) } : {},
    );
    if (next.label === picked.label) {
      this.deps.say(
        `\n[radar] The lead's ${picked.label} stopped (${down}) and it has no other configuration that can run now. Add one on the Models page (or radar models route lead …), then run radar lead again.\n`,
      );
      return 1;
    }
    const carry = carryFrom(this.c, live);
    event(this.c.db, "agent:lead", "lead_switched", null, { from: picked.label, to: next.label, why: down });
    this.deps.say(
      `\n[radar] The lead's ${picked.label} stopped: ${down}\n[radar] Continuing on ${next.label}, with what you'd discussed so far.\n\n`,
    );
    this.open(next, undefined, { from: picked, why: down, carry, back: false });
    return null;
  }

  /** The lead's first runnable configuration, when it's ahead of the one it runs on and its connection isn't held. */
  private better(live: Live, now: number): Attended | null {
    const cur = live.picked;
    if (!cur.route) return null;
    const ctx = this.ctx();
    let best: Attended;
    try {
      best = attendedRoute(ctx, "lead");
    } catch {
      return null;
    }
    if (!best.route || best.label === cur.label) return null;
    const acct = accountOf(best.route);
    // Every connection held: attendedRoute still names one (you're there to talk). That's no way back.
    if (agentsFailing(this.c.db, now, acct) || budgetHold(this.c.db, ctx.cfg, acct)) return null;
    let tier: "frontier" | "small" = "frontier";
    try {
      tier = loadRole(this.c.home, "lead").tier;
    } catch {}
    const order = routesFor(ctx.cfg, "lead", tier, installed).routes.map(routeText);
    const b = order.indexOf(best.label);
    const c = order.indexOf(cur.label);
    return b >= 0 && (c < 0 || b < c) ? best : null;
  }

  /** The connection whose limit must be shown to be gone before going back to it, or null when nothing needs proving:
   *  its last agent exit wasn't the agent being down, or a `limit_lifted` (or `radar resume`) came after it. */
  private unproven(to: Attended): string | null {
    if (!to.route) return null;
    const acct = accountOf(to.route);
    const last = lastAgentExit(this.c.db, acct);
    if (!last || !(isAgentDown(String(last.payload.why ?? "")) || last.payload.stalled === true)) return null;
    const lifted = Math.max(lastLimitLiftedSeq(this.c.db, acct) ?? 0, lastResumedSeq(this.c.db) ?? 0);
    return lifted > last.seq ? null : acct;
  }

  /** Every LEAD_RETURN_POLL_MS on a fallback: is a better configuration usable, and its limit shown to be gone? Then,
   *  at a quiet moment, back to it. */
  private async maybeReturn(live: Live, now: number): Promise<void> {
    if (!this.deps.io || !live.picked.route) return;
    if (!this.returnTo) {
      if (this.check) {
        if (this.check.done === undefined) return;
        const { to, done } = this.check;
        this.check = null;
        if (!done) return; // still limited: the next look is a poll away
        this.returnTo = to;
      } else {
        if (now - this.lastPoll < LEAD_RETURN_POLL_MS) return;
        this.lastPoll = now;
        const best = this.better(live, now);
        if (!best) return;
        const acct = this.unproven(best);
        if (acct) {
          const p = this.deps.checkLimit(acct);
          if (!p) {
            // A harness with no limit check: the hold's end is all there is to go on. One that stopped answering
            // held nothing (its silence named no reset), so it gets LIMIT_HOLD_MS before the lead tries it again.
            if (adapterOf(best.h.name)?.limitCheck) return;
            const last = lastAgentExit(this.c.db, acct);
            if (last?.payload.stalled === true && now - last.at < LIMIT_HOLD_MS) return;
            this.returnTo = best;
            return;
          }
          const chk: { to: Attended; done?: boolean } = { to: best };
          this.check = chk;
          p.then(
            (ok) => {
              chk.done = ok;
            },
            () => {
              chk.done = false;
            },
          );
          return;
        }
        this.returnTo = best;
      }
    }
    const to = this.returnTo;
    const still = this.better(live, now);
    if (!to || !still || still.label !== to.label) {
      this.returnTo = null;
      return;
    }
    if (!(await this.quiet(live, now))) return;
    event(this.c.db, "agent:lead", "lead_switched", null, { from: live.picked.label, to: to.label, why: RETURN_WHY });
    this.stopping = { kind: "return", to };
    this.returnTo = null;
    live.child.kill();
  }

  /** Why the session has stopped answering, once that's shown: a message reached it LEAD_STALL_MS ago and since then
   *  it has called no tool and ended no turn, its tab is quiet (not working, nothing typed), and its connection's limit
   *  check didn't go through (or its harness has none). Null meanwhile, while a check runs, and when one went through
   *  (it's slow, not down: nothing more for that message). */
  private async stalled(live: Live, now: number): Promise<string | null> {
    if (!this.deps.io || !live.picked.route) return null;
    const { asked, alive } = leadPulse(this.c.db);
    if (asked < live.since || alive >= asked || now - asked < LEAD_STALL_MS) return null;
    const acct = accountOf(live.picked.route);
    // Nowhere else to go: stopping it would only end the conversation.
    try {
      if (attendedRoute(this.ctx(), "lead", { avoid: acct }).label === live.picked.label) return null;
    } catch {
      return null;
    }
    const mins = Math.floor((now - asked) / 60_000);
    const silent = `Radar's session hasn't answered for ${mins} minutes (no tool call or finished turn since a message reached it)`;
    const s = this.stall?.asked === asked ? this.stall : null;
    if (s) {
      if (s.done !== false) return null; // a check is running, or it went through
      return (await this.quiet(live, now)) ? `${silent}, and a check request on ${acct} didn't go through` : null;
    }
    if (!(await this.quiet(live, now))) return null;
    if (!adapterOf(live.picked.h.name)?.limitCheck) return silent;
    const p = this.deps.checkLimit(acct);
    if (!p) return null; // one ran in the last few minutes: the next look tries again
    const chk: { asked: number; done?: boolean } = { asked };
    this.stall = chk;
    p.then(
      (ok) => {
        chk.done = ok;
      },
      () => {
        chk.done = false;
      },
    );
    return null;
  }

  /** Whether the lead's tab is at a quiet moment: not working or waiting on the person, its screen unchanged for
   *  LEAD_QUIET_MS, nothing typed in its input box. */
  private async quiet(live: Live, now: number): Promise<boolean> {
    const io = this.deps.io;
    if (!io) return false;
    const pane = await io.leadPane();
    if (!pane || pane.agentStatus === "working" || pane.agentStatus === "blocked") {
      live.quiet = { screen: null, since: now };
      return false;
    }
    const screen = await io.screen(pane.id);
    if (screen !== live.quiet.screen) {
      live.quiet = { screen, since: now };
      return false;
    }
    const input = tuiOf(live.picked.h.name).input(screen);
    if (input) return false; // the person's draft (or a menu): never switched out from under it
    return now - live.quiet.since >= LEAD_QUIET_MS;
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** What happened in a session, for the next one: the conversation's last turns where its harness's log can be read;
 *  else what was typed into its tab (the person's lines: Radar's own `[radar]`/`[conductor]` ones are left out) and
 *  what the lead did, from the event log. */
export function carryFrom(c: AttendedCtx, live: { picked: Attended; tail: Tail; since: number }): string {
  const h = live.picked.h.name;
  const a = adapterOf(h);
  if (a?.sessionLog) {
    const said = summarize(live.tail.all(), CARRY_CHARS, h);
    return said ? `The conversation so far (latest last):\n${said}` : "";
  }
  const typed = (a?.typedLog?.(c.home.root, { since: live.since }) ?? []).filter((t) => !OWN_TAG.test(t.text.trim()));
  const did = leadActionsSince(c.db, live.since);
  const parts: string[] = [];
  let used = 0;
  const lines = typed
    .reverse()
    .map((t) => `- ${local(t.at, "time")} ${clip(t.text.replace(/\s+/g, " ").trim(), 600)}`)
    .filter((l) => {
      used += l.length;
      return used <= CARRY_CHARS - 600;
    })
    .reverse();
  if (lines.length)
    parts.push(`What the person typed into ${a?.label ?? h} meanwhile (latest last; its replies can't be read back):\n${lines.join("\n")}`);
  if (did.length)
    parts.push(
      `What you did there (from the event log):\n${did.map((d) => `- ${local(d.at, "time")} ${d.kind}${d.ticket ? ` ${d.ticket}` : ""}`).join("\n")}`,
    );
  return parts.join("\n\n");
}

/** The first message after a switch: what happened, where it is now, and what was said. */
function switchText(to: Attended, s: Switched): string {
  const head = s.back
    ? `[radar] Back on ${to.label} (${s.why}), in the conversation you had here before you moved to ${s.from.label}. Catch up on what happened meanwhile (below), tell the person in one line that you're back, then read \`radar events\` and drive what needs you.`
    : `[radar] Your last session ran on ${s.from.label}, which stopped (${s.why}). You're now on ${to.label}. Pick up where it left off; don't ask the person to repeat themselves. Tell them in one line that you switched, then read \`radar events\` and drive what needs you.`;
  return [head, s.carry].filter(Boolean).join("\n\n");
}

/** The lead's conversation, kept going across its configurations (LeadSessions), with production's processes: the
 *  harness in this terminal, Herdr for its tab (when `radar lead` runs in one), the conductor's limit check. Returns
 *  when you leave it. */
async function runLeadSessions(c: AttendedCtx, first?: Session): Promise<number> {
  const pane = herdrRunning() ? HerdrWakeIO.currentPane() : null;
  const s = new LeadSessions(c, {
    spawn(argv, env, cwd) {
      const child = spawn(argv[0] as string, argv.slice(1), { cwd, stdio: "inherit", env });
      return {
        exited: new Promise<number>((res) => child.on("exit", (n: number | null) => res(n ?? 0))),
        kill() {
          child.kill("SIGTERM");
          setTimeout(() => child.kill("SIGKILL"), 5000).unref();
        },
      };
    },
    io: pane ? new HerdrWakeIO(new Herdr(), c.cfg.workspace, undefined, pane) : null,
    checkLimit: (account) => checkLimit({ db: c.db, home: c.home, log: c.log }, account)?.then((r) => r.ok) ?? null,
    say: (line) => process.stderr.write(line),
    config: () => loadConfig(c.home),
    sane: () => spawnSync("stty", ["sane"], { stdio: "inherit" }),
  });
  s.start(first);
  for (;;) {
    await s.idle();
    const code = await s.step();
    if (code !== null) return code;
  }
}
