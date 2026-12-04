// Autonomy and holds (docs/plans/driving.md): how far Radar drives a workstream's work without asking, one level per
// stream (General included), within a ceiling only the person sets; and a hold, a state in which a stream starts
// nothing.
//
//   0 off    only the person queues the stream's work; what the lead files there is a proposal
//   1 ask    the lead plans and queues; each batch it queued waits in the person's inbox for a yes (src/tasks/drive.ts)
//   2 queue  the lead queues its own planned work: the default, and how Radar worked before levels
//   3 plan, 4 drive: plan passes, and milestone to milestone. Not built yet: setting one is refused.
//
// Who sets what. The person sets the ceiling (a stream's autonomy_max, else config autonomyMax) and pins. The lead sets
// the level for the task, at or below the ceiling, with a reason. A level the person set is a pin: the lead may lower
// it, not raise it, until the person unpins it. General's level, ceiling and pin are config's autonomy, autonomyMax and
// autonomyPinned (the default for every stream without its own). Every change is an `autonomy_set` event, one per field,
// with the reason.
//
// What a level allows is enforced by code, not the lead's prompt: the conductor starts a ticket the lead queued only
// when its stream's level allows it (startBlock), the lead's filing into a stream at level 0 becomes a proposal
// (leadQueueBlocked), and a held stream starts nothing.
import { type Actor, type Db, event, tx } from "../data/db.ts";
import { approvedSince, lastQueued } from "../data/queries/tasks.ts";
import * as streams from "../data/tables/streams.ts";
import { type Config, DEFAULT_CONFIG, patchConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { local, nowMs } from "../lib/time.ts";
import { GENERAL, getStream, type Stream, StreamError } from "./streams.ts";
import { isLead } from "./tickets.ts";

export const LEVELS = ["off", "ask", "queue", "plan", "drive"] as const;
/** The highest level built today. */
export const BUILT = 2;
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

type Cfg = Pick<Config, "autonomy" | "autonomyMax" | "autonomyPinned">;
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
  const level = own ? (s?.autonomy as number) : (cfg.autonomy ?? 2);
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
  // The lead counts as an agent here however its command is recorded (`human:<you> via lead` included): the ceiling and
  // pins bound it, so it can't set them, even in the person's session.
  const lead = isLead(actor);
  const agent = actor.startsWith("agent:") || lead;
  if (agent && !lead)
    throw new StreamError("a stream's autonomy is the lead's or the person's to set: say in your handoff what should change");
  if (agent && (ch.max !== undefined || ch.pin !== undefined))
    throw new StreamError(`${label}'s ceiling and pin are the person's: ask them (radar ask), with the command as the recommended option`);
  if (ch.level !== undefined && ch.level > BUILT)
    throw new StreamError(
      `autonomy ${levelText(ch.level)} isn't built yet (plan passes, then drive, come next: docs/plans/driving.md); the highest today is ${levelText(BUILT)}`,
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
        // The caller's settings follow (DEFAULT_CONFIG, what loadConfig gives with no file, is shared: never changed).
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

// ------------------------------------------------------------------------------------------------------------ holds

/** Holds a stream: it starts nothing until it's resumed. Holding again changes why and until, not since. */
export function holdStream(db: Db, actor: Actor, name: string, o: { why: string; until?: number | null }): Stream {
  if (name === GENERAL)
    throw new StreamError("General can't be held: hold a stream, or put its tickets in backlog (radar status <id> backlog --why …)");
  if (actor.startsWith("agent:") && !isLead(actor))
    throw new StreamError("holding a stream is the lead's or the person's: say in your handoff what should wait");
  const s = getStream(db, name);
  if (!s) throw new StreamError(`no stream ${name} (radar stream)`);
  if (!o.why?.trim()) throw new StreamError("say why (--why): it's shown wherever the hold is");
  const now = nowMs();
  if (o.until !== undefined && o.until !== null && o.until <= now) throw new StreamError(`--until is in the past (${local(o.until)})`);
  const since = s.held_since ?? now;
  tx(db, () => {
    streams.patch(db, name, { held_why: o.why.trim(), held_since: since, held_until: o.until ?? null, updated_at: now });
    event(db, actor, "stream_held", null, {
      name,
      why: o.why.trim(),
      since,
      until: o.until ?? null,
      ...(s.held_since !== null ? { again: true } : {}),
    });
  });
  return getStream(db, name) as Stream;
}

/** Ends a stream's hold: its ready tickets start again. */
export function resumeStream(db: Db, actor: Actor, name: string): Stream {
  if (actor.startsWith("agent:") && !isLead(actor)) throw new StreamError("resuming a stream is the lead's or the person's");
  const s = getStream(db, name);
  if (!s) throw new StreamError(`no stream ${name} (radar stream)`);
  if (s.held_since === null) throw new StreamError(`stream ${name} isn't held`);
  tx(db, () => {
    streams.patch(db, name, { held_why: null, held_since: null, held_until: null, updated_at: nowMs() });
    event(db, actor, "stream_resumed", null, { name, since: s.held_since, why: s.held_why });
  });
  return getStream(db, name) as Stream;
}

/** A hold, in words: "held since … (why), until …". */
export function holdText(s: Pick<Stream, "held_why" | "held_since" | "held_until">): string {
  if (s.held_since === null) return "";
  return `held since ${local(s.held_since)}${s.held_why ? ` (${s.held_why})` : ""}${s.held_until ? `, until ${local(s.held_until)}` : ""}`;
}

/** A hold that has lasted past its --until, or a week with none: the lead hears once. */
export const holdOverdue = (s: Pick<Stream, "held_since" | "held_until">, now = nowMs()): boolean =>
  s.held_since !== null && (s.held_until !== null ? now > s.held_until : now - s.held_since > HOLD_NOTE_MS);

// ----------------------------------------------------------------------------------------- who may start what

/** Who last put a ticket on the queue (filed it into todo, or moved it there), or null. */
export function queuedBy(db: Db, id: string): { actor: string; seq: number; at: number } | null {
  return lastQueued(db, id) ?? null;
}

/** Whether the person said yes to a batch with this ticket in it since `after` (src/tasks/drive.ts). The lead's
 *  yes isn't one, whatever its actor says. */
export const approved = (db: Db, id: string, after: number): boolean => approvedSince(db, id, after);

/** Why the conductor may not start `t` now, by its stream's state (null: it may): the stream is held, or below level 2
 *  the lead queued it and the person hasn't said yes. Retries and Radar's own rounds start as the queuing allowed. */
export function startBlock(db: Db, cfg: Cfg, s: Stream | null, t: { id: string }): string | null {
  if (s?.held_since != null) return `stream ${s.name} is ${holdText(s)}`;
  const a = autonomyOf(cfg, s);
  if (a.effective >= 2) return null;
  const q = queuedBy(db, t.id);
  if (!q || !isLead(q.actor)) return null;
  const label = s ? `stream ${s.name}` : "General";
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
