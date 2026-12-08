// Autonomy and holds (docs/plans/driving.md): how far Radar drives a workstream's work without asking, one level per
// stream (General included), within a ceiling only the person sets; and a hold, a state in which a stream starts no
// new work. A hold stops follow-through on PRs already open (their rounds, reviews and step-backs) only when it's held
// with --all (held_all).
//
//   0 off    only the person queues the stream's work; what the lead files there is a proposal
//   1 ask    the lead plans and queues; each batch it queued waits in the person's inbox for a yes (src/tasks/drive.ts)
//   2 queue  the lead queues its own planned work
//   3 plan   as 2, and a starved stream gets a plan pass that queues its next batch (src/tasks/planpass.ts) (the default)
//   4 drive: milestone to milestone. Above BUILT: setting one is refused.
//
// Who sets what. The person sets the ceiling (a stream's autonomy_max, else config autonomyMax) and pins. The lead sets
// the level for the task, at or below the ceiling, with a reason. A level the person set is a pin: the lead may lower
// it, not raise it, until the person unpins it. General's level, ceiling and pin are config's autonomy, autonomyMax and
// autonomyPinned (the default for every stream without its own). Every change is an `autonomy_set` event, one per field,
// with the reason.
//
// What a level allows is enforced in code: the conductor starts a ticket the lead queued only
// when its stream's level allows it (startBlock), the lead's filing into a stream at level 0 becomes a proposal
// (leadQueueBlocked), and a held stream starts no new work and takes none an agent queues (queueHeld). General can be
// held too: its hold is config's generalHold, a stream's is its held_* columns (holdOf reads either).
import { type Actor, type Db, event, tx } from "../data/db.ts";
import { approvedSince, lastQueued } from "../data/queries/tasks.ts";
import * as streams from "../data/tables/streams.ts";
import { type Config, DEFAULT_CONFIG, loadConfig, patchConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { local, nowMs } from "../lib/time.ts";
import { GENERAL, getStream, type Stream, StreamError } from "./streams.ts";
import { isLead } from "./tickets.ts";

export const LEVELS = ["off", "ask", "queue", "plan", "drive"] as const;
/** The highest level that may be set. */
export const BUILT = 3;
/** How long a hold may last with no --until before the lead hears it's still on. */
export const HOLD_NOTE_MS = 7 * 86_400_000;

export const levelText = (n: number) => `${n} (${LEVELS[n] ?? "?"})`;

/** A level as typed: 0-4, or its name. */
export function parseLevel(v: unknown, what = "autonomy"): number {
  const s = String(v ?? "")
    .trim()
    .toLowerCase();
  const n = /^\d$/.test(s) ? Number(s) : (LEVELS as readonly string[]).indexOf(s);
  if (!Number.isInteger(n) || n < 0 || n > 4) throw new StreamError(`${what} is 0-4 or off, ask, queue, plan, drive (not ${String(v)})`);
  return n;
}

type Cfg = Pick<Config, "autonomy" | "autonomyMax" | "autonomyPinned" | "generalHold">;
export type Autonomy = {
  stream: string | null;
  /** The level set (the stream's own, else config's). */
  level: number;
  /** The ceiling (the stream's own, else config's). */
  max: number;
  pinned: boolean;
  /** What applies: the level, never above the ceiling. */
  effective: number;
  /** The stream has a level, a ceiling, of its own. */
  own: boolean;
  ownMax: boolean;
};

/** A stream's autonomy (null: General's). */
export function autonomyOf(cfg: Cfg, s: Stream | null): Autonomy {
  const own = s?.autonomy != null;
  const ownMax = s?.autonomy_max != null;
  const level = own ? (s?.autonomy as number) : (cfg.autonomy ?? 3);
  const max = ownMax ? (s?.autonomy_max as number) : (cfg.autonomyMax ?? 3);
  const pinned = own ? Boolean(s?.pinned) : Boolean(cfg.autonomyPinned);
  return { stream: s?.name ?? null, level, max, pinned, effective: Math.min(level, max), own, ownMax };
}

/** In words: "1 (ask), ceiling 3, pinned"; a level set above its ceiling says so. */
export function autonomyLine(a: Autonomy): string {
  return `${levelText(a.effective)}${a.level > a.max ? ` (set to ${a.level}, held to its ceiling)` : ""}, ceiling ${a.max}${a.pinned ? ", pinned by the person" : ""}`;
}

/** By name (`general` or null: General). */
export function streamAutonomy(db: Db, cfg: Cfg, name: string | null): Autonomy {
  return autonomyOf(cfg, name === null || name === GENERAL ? null : getStream(db, name));
}

export type AutonomyChange = { level?: number; max?: number; pin?: boolean; why?: string };

/** Changes a stream's (null or `general`: General's) level, ceiling or pin, as `actor`, keeping who-may-set-what. */
export function setAutonomy(c: { db: Db; home: Home; cfg: Config }, actor: Actor, name: string | null, ch: AutonomyChange): Autonomy {
  const general = name === null || name === GENERAL;
  const s = general ? null : getStream(c.db, name as string);
  if (!general && !s) throw new StreamError(`no stream ${name} (radar stream)`);
  const label = general ? "General" : `stream ${name}`;
  const cur = autonomyOf(c.cfg, s);
  // The lead counts as an agent however its command is recorded (`human:<user> via lead` included): it can't set the
  // ceiling or pins that bound it.
  const lead = isLead(actor);
  const agent = actor.startsWith("agent:") || lead;
  if (agent && !lead)
    throw new StreamError("a stream's autonomy is the lead's or the person's to set: say in your handoff what should change");
  if (agent && (ch.max !== undefined || ch.pin !== undefined))
    throw new StreamError(`${label}'s ceiling and pin are the person's: ask them (radar ask), with the command as the recommended option`);
  if (ch.level !== undefined && ch.level > BUILT)
    throw new StreamError(
      `autonomy ${levelText(ch.level)} isn't built yet (drive comes next: docs/plans/driving.md); the highest today is ${levelText(BUILT)}`,
    );
  const max = ch.max ?? cur.max;
  if (ch.level !== undefined && ch.level > max)
    throw new StreamError(
      `autonomy ${levelText(ch.level)} is above ${label}'s ceiling (${max}): only the person raises it (radar stream set ${general ? GENERAL : name} --autonomy-max N)`,
    );
  if (agent && ch.level !== undefined) {
    if (!ch.why?.trim()) throw new StreamError("say why (--why): it's recorded, and the person sees it");
    if (cur.pinned && ch.level > cur.level)
      throw new StreamError(`the person pinned ${label} at ${levelText(cur.level)}: you may lower it, not raise it, until they unpin it`);
  }
  // The person setting the level pins it (unless they say --unpin); the lead's change leaves the pin as it was.
  const pinned = ch.pin ?? (ch.level !== undefined && !agent ? true : cur.pinned);
  const level = ch.level ?? cur.level;
  const changed: { field: "level" | "max" | "pinned"; from: number | boolean; to: number | boolean }[] = [];
  if (level !== cur.level || (ch.level !== undefined && !cur.own && !general)) changed.push({ field: "level", from: cur.level, to: level });
  if (max !== cur.max || (ch.max !== undefined && !cur.ownMax && !general)) changed.push({ field: "max", from: cur.max, to: max });
  if (pinned !== cur.pinned) changed.push({ field: "pinned", from: cur.pinned, to: pinned });
  let cfgNow: Config | null = null;
  return tx(c.db, () => {
    if (general) {
      const patch: Partial<Config> = {};
      if (level !== cur.level) patch.autonomy = level;
      if (max !== cur.max) patch.autonomyMax = max;
      if (pinned !== cur.pinned) patch.autonomyPinned = pinned;
      if (Object.keys(patch).length) {
        const next = patchConfig(c.home, patch).config;
        // The caller's settings follow, except DEFAULT_CONFIG, which is shared and never mutated.
        if (c.cfg !== DEFAULT_CONFIG) Object.assign(c.cfg, next);
        else cfgNow = next;
      }
    } else {
      const ownLevel = ch.level !== undefined || ch.pin !== undefined ? level : (s?.autonomy ?? null);
      streams.patch(c.db, name as string, {
        autonomy: ownLevel,
        autonomy_max: ch.max !== undefined ? max : (s?.autonomy_max ?? null),
        pinned: ownLevel === null ? 0 : pinned ? 1 : 0,
        updated_at: nowMs(),
      });
    }
    const after = general ? autonomyOf(cfgNow ?? c.cfg, null) : autonomyOf(c.cfg, getStream(c.db, name as string));
    for (const x of changed)
      event(c.db, actor, "autonomy_set", null, {
        stream: general ? null : name,
        field: x.field,
        from: x.from,
        to: x.to,
        effective: { from: cur.effective, to: after.effective },
        pinned: cur.pinned,
        why: ch.why?.trim() ?? "",
      });
    return after;
  });
}

/** A hold's fields: a stream's own, or General's (config generalHold). held_since null: not held. */
export type Hold = Pick<Stream, "held_why" | "held_since" | "held_until" | "held_all" | "held_by">;
const NOT_HELD: Hold = { held_why: null, held_since: null, held_until: null, held_all: false, held_by: null };

/** A stream's hold (null: General's). */
export function holdOf(cfg: Pick<Config, "generalHold">, s: Stream | null): Hold {
  if (s) return { held_why: s.held_why, held_since: s.held_since, held_until: s.held_until, held_all: s.held_all, held_by: s.held_by };
  const g = cfg.generalHold;
  return g
    ? { held_why: g.why, held_since: g.since, held_until: g.until ?? null, held_all: g.all === true, held_by: g.by ?? null }
    : NOT_HELD;
}

/** What holding and resuming need: General's hold lives in config, so it needs the home and the caller's settings. */
type HoldCtx = Db | { db: Db; home?: Home; cfg?: Config };

/** Changes General's hold in config.json, and in the caller's settings (never DEFAULT_CONFIG, which is shared). */
function setGeneralHold(c: HoldCtx, hold: Config["generalHold"]): void {
  const home = "db" in c ? c.home : undefined;
  const cfg = "db" in c ? c.cfg : undefined;
  if (!home) throw new StreamError("General's hold lives in config: hold it with radar stream hold general");
  const next = patchConfig(home, { generalHold: hold }).config;
  if (cfg && cfg !== DEFAULT_CONFIG) cfg.generalHold = next.generalHold;
}

/** Holds a stream (`general`: General): it starts no new work until it's resumed, and the lead can't queue work in it.
 *  Rounds, reviews and step-backs on its open PRs still start unless `all`. Holding again changes why, until and
 *  scope, not since. Returns the hold. */
export function holdStream(c: HoldCtx, actor: Actor, name: string, o: { why: string; until?: number | null; all?: boolean }): Hold {
  const db = "db" in c ? c.db : c;
  const general = name === GENERAL;
  if (actor.startsWith("agent:") && !isLead(actor))
    throw new StreamError("holding a stream is the lead's or the person's: say in your handoff what should wait");
  const s = general ? null : getStream(db, name);
  if (!general && !s) throw new StreamError(`no stream ${name} (radar stream)`);
  if (!o.why?.trim()) throw new StreamError("say why (--why): it's shown wherever the hold is");
  const now = nowMs();
  if (o.until !== undefined && o.until !== null && o.until <= now) throw new StreamError(`--until is in the past (${local(o.until)})`);
  const cur = general ? holdOf(currentCfg(c), null) : (s as Stream);
  const since = cur.held_since ?? now;
  const hold: Hold = { held_why: o.why.trim(), held_since: since, held_until: o.until ?? null, held_all: o.all === true, held_by: actor };
  tx(db, () => {
    if (general) setGeneralHold(c, { why: hold.held_why as string, since, until: hold.held_until, all: hold.held_all, by: actor });
    else streams.patch(db, name, { ...hold, held_all: hold.held_all ? 1 : 0, updated_at: now });
    event(db, actor, "stream_held", null, {
      name,
      why: hold.held_why,
      since,
      until: hold.held_until,
      ...(hold.held_all ? { all: true } : {}),
      ...(cur.held_since !== null ? { again: true } : {}),
    });
  });
  return hold;
}

/** Ends a stream's (`general`: General's) hold: its ready tickets start again. */
export function resumeStream(c: HoldCtx, actor: Actor, name: string): Hold {
  const db = "db" in c ? c.db : c;
  const general = name === GENERAL;
  if (actor.startsWith("agent:") && !isLead(actor)) throw new StreamError("resuming a stream is the lead's or the person's");
  const s = general ? null : getStream(db, name);
  if (!general && !s) throw new StreamError(`no stream ${name} (radar stream)`);
  const cur = general ? holdOf(currentCfg(c), null) : (s as Stream);
  if (cur.held_since === null) throw new StreamError(`${general ? "General" : `stream ${name}`} isn't held`);
  tx(db, () => {
    if (general) setGeneralHold(c, null);
    else streams.patch(db, name, { ...NOT_HELD, held_all: 0, updated_at: nowMs() });
    event(db, actor, "stream_resumed", null, { name, since: cur.held_since, why: cur.held_why });
  });
  return NOT_HELD;
}

/** General's hold as it is now: config.json's when the home is known (another process may have changed it). */
function currentCfg(c: HoldCtx): Pick<Config, "generalHold"> {
  if ("db" in c && c.home) return loadConfig(c.home);
  return "db" in c && c.cfg ? c.cfg : DEFAULT_CONFIG;
}

/** A hold, in words: "held since … (why), until …", and "everything" when it stops PR follow-through too. */
export function holdText(s: Pick<Stream, "held_why" | "held_since" | "held_until"> & Partial<Pick<Stream, "held_all">>): string {
  if (s.held_since === null) return "";
  return `held${s.held_all ? " (everything)" : ""} since ${local(s.held_since)}${s.held_why ? ` (${s.held_why})` : ""}${s.held_until ? `, until ${local(s.held_until)}` : ""}`;
}

/** A hold as a PR's waiting text: "held: stream x until 00:00 — why" (`name` null: General). */
export function holdLine(name: string | null, h: Hold): string {
  if (h.held_since === null) return "";
  return `held: ${name ? `stream ${name}` : "General"} ${h.held_until ? `until ${local(h.held_until, "time")}` : "until resumed"}${h.held_why ? ` — ${h.held_why}` : ""}`;
}

/** A hold that has lasted past its --until, or a week with none: the lead hears once. */
export const holdOverdue = (s: Pick<Stream, "held_since" | "held_until">, now = nowMs()): boolean =>
  s.held_since !== null && (s.held_until !== null ? now > s.held_until : now - s.held_since > HOLD_NOTE_MS);

/** Who last put a ticket on the queue (filed it into todo, or moved it there), or null. */
export function queuedBy(db: Db, id: string): { actor: string; seq: number; at: number } | null {
  return lastQueued(db, id) ?? null;
}

/** Whether the person said yes to a batch with this ticket in it since `after` (src/tasks/drive.ts). The lead's
 *  yes isn't one, whatever its actor says. */
export const approved = (db: Db, id: string, after: number): boolean => approvedSince(db, id, after);

/** Why the conductor may not start `t` now, by its stream's state (null: it may): the stream is held, or below level 2
 *  the lead queued it and the person hasn't said yes. Retries and Radar's own rounds start as the queuing allowed.
 *  `followThrough`: `t` is a round, review or step-back on an open PR (src/prs/closeout.ts prFollowThrough), which a
 *  hold stops only when it's held with --all. */
export function startBlock(db: Db, cfg: Cfg, s: Stream | null, t: { id: string }, o: { followThrough?: boolean } = {}): string | null {
  const label = s ? `stream ${s.name}` : "General";
  const h = holdOf(cfg, s);
  if (h.held_since !== null && (h.held_all || !o.followThrough)) return `${label} is ${holdText(h)}`;
  const a = autonomyOf(cfg, s);
  if (a.effective >= 2) return null;
  const q = queuedBy(db, t.id);
  if (!q || !isLead(q.actor)) return null;
  if (a.effective === 1)
    return approved(db, t.id, q.seq)
      ? null
      : `${label} is at autonomy 1 (ask): the lead queued it, so it waits for the person's yes on the batch (their inbox)`;
  return `${label} is at autonomy 0 (off): only the person queues its work, and the lead queued this one`;
}

/** Whether the lead's queuing work in a stream is refused (level 0: only the person queues there): the autonomy, or null. */
export function leadQueueBlocked(cfg: Cfg, actor: Actor, s: Stream | null): Autonomy | null {
  if (!isLead(actor)) return null;
  const a = autonomyOf(cfg, s);
  return a.effective === 0 ? a : null;
}

/** Why an agent may not queue work in a held stream (null: it may). A hold says the stream's work waits, so only the
 *  person queues there while it's on; the lead files what should wait in backlog, or lifts its own hold. */
export function queueHeld(cfg: Cfg, actor: Actor, s: Stream | null): string | null {
  if (!actor.startsWith("agent:") && !isLead(actor)) return null;
  const h = holdOf(cfg, s);
  if (h.held_since === null) return null;
  const name = s?.name ?? GENERAL;
  return `${s ? `stream ${name}` : "General"} is ${holdText(h)}: nothing starts there and you don't queue its work. File it with --backlog --why "…" to wait for the hold, or, if the person wants it to run now, the hold is lifted with radar stream resume ${name}`;
}
