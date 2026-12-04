// The agent being down: a usage limit or a lost login, which no ticket can fix and which costs none an attempt
// (AGENTS.md, "Agent down"). Known by its message, whoever wrote it: the providers' own words are here (a 429, "quota",
// "insufficient credits", "invalid api key"); each harness adds its own in its adapter (`down`: Claude Code's "Please
// run /login", Codex's "Please sign in again", Grok Build's "Not signed in"), so a new harness brings its wording in its
// own folder. Every harness's words are read for every message: a run doesn't have to say which harness wrote it.
//
// The conductor (holds), runRole and the gate (one-shots), the lead's fallback and the invariants all ask these
// (src/conductor/conductor.ts re-exports them).
import { nowMs, systemZone, zone } from "../lib/time.ts";
import { ADAPTERS } from "./registry.ts";

// "Claude AI usage limit reached", a 429 from an API, "Rate limit reached". Providers' own words too: OpenRouter's
// "Key limit exceeded" and 402 "Insufficient credits", spend caps on a key.
const USAGE_LIMIT =
  /usage limit|limit reached|quota|out of credits|insufficient (?:credits|funds|balance)|credit limit|key limit|spend(?:ing)? (?:cap|limit)|payment required|\b402\b|rate.?limit|too many requests|\b429\b/i;
// An API key that doesn't work, a login the provider refused: no ticket can run until the person signs in again.
const LOGGED_OUT = /not logged in|invalid api key|authentication_error|401 unauthorized/i;

const said = (why: string | null | undefined, core: RegExp, words: "limit" | "login") =>
  !!why && (core.test(why) || ADAPTERS.some((a) => a.down?.[words]?.test(why) ?? false));

export const isUsageLimit = (why: string | null | undefined) => said(why, USAGE_LIMIT, "limit");
export const isLoggedOut = (why: string | null | undefined) => said(why, LOGGED_OUT, "login");
/** The agent itself is down (a limit or a lost login), not the ticket: such a death costs the ticket no attempt. */
export const isAgentDown = (why: string | null | undefined) => isUsageLimit(why) || isLoggedOut(why);

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** When a usage-limit message says it resets: "…|<epoch seconds>", an ISO time, or a wall-clock time in a harness's
 *  words (its `down.resets`: Claude Code's "resets 8:40pm (America/Denver)", "resets Dec 3, 9am (…)"; Codex's "try
 *  again at 9:41 PM", "Try again at Dec 4th, 2026 9:41 PM"): the next such time after `now`, in that zone. */
export function resetTime(why: string, now = nowMs()): number | null {
  const epoch = /\|\s*(\d{10})\b/.exec(why);
  if (epoch) return Number(epoch[1]) * 1000;
  const iso = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})/.exec(why);
  if (iso) {
    try {
      return Temporal.Instant.from(iso[0]).epochMilliseconds;
    } catch {}
  }
  for (const a of ADAPTERS)
    for (const re of a.down?.resets ?? []) {
      const g = re.exec(why)?.groups;
      if (!g?.h || !g.ap) continue;
      const t = wallClock(why, g, now);
      if (t !== null) return t;
    }
  return null;
}

/** A wall-clock reset (named groups h, ap, and optionally m, mon, day, year, tz) as the next such time after `now`. */
function wallClock(why: string, g: Record<string, string | undefined>, now: number): number | null {
  try {
    const hour = (Number(g.h) % 12) + ((g.ap as string).toLowerCase() === "pm" ? 12 : 0);
    // The agent writes the machine's zone name and means it as the machine's clock reads it (not Radar's timeZone).
    const named = g.tz?.trim();
    const at = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(!named || named === zone() ? systemZone(now) : named);
    const month = g.mon ? MONTHS.indexOf(g.mon.slice(0, 3).toLowerCase()) + 1 : 0;
    const year = g.year ? Number(g.year) : 0;
    let t = at.with({
      ...(year ? { year } : {}),
      ...(month ? { month, day: Number(g.day) } : {}),
      hour,
      minute: Number(g.m ?? 0),
      second: 0,
      millisecond: 0,
      microsecond: 0,
      nanosecond: 0,
    });
    if (!year && Temporal.ZonedDateTime.compare(t, at) <= 0) {
      // Just past: the agent's clock and ours disagree about the zone's offset (tz data differ, e.g. a DST rule
      // change one side hasn't got), so it means an hour later; well past means the next one.
      const shifted = t.add({ hours: 1 });
      t = !month && Temporal.ZonedDateTime.compare(shifted, at) > 0 ? shifted : month ? t.add({ years: 1 }) : t.add({ days: 1 });
    }
    // A "5-hour limit" resets within five hours, whatever the parse says.
    if (/\b5-hour\b/i.test(why)) return Math.min(t.epochMilliseconds, now + 5 * 3600_000);
    return t.epochMilliseconds;
  } catch {
    return null;
  }
}
