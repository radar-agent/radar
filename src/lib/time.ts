// Time, on Temporal (built into Node 26). The one place Radar reads the clock, parses a date or formats one.
// The database stores instants as epoch milliseconds (integers sort and index cheaply, and round-trip exactly through
// Temporal.Instant); everything else works in Temporal and converts at that boundary. A test keeps `Date` out of src/.

// The clock, which incident replays (evals/) and tests can set and move: every event, claim and hold reads it here.
let fixed: number | null = null;
/** Now, as epoch milliseconds (what the database stores). */
export const nowMs = (): number => fixed ?? Temporal.Now.instant().epochMilliseconds;
/** For replays and tests: stop the clock at `ms` (null: the real clock again). */
export const setClock = (ms: number | null) => void (fixed = ms);
/** For replays and tests: move a stopped clock forward. */
export const advanceClock = (ms: number) => {
  if (fixed === null) throw new Error("advanceClock: the clock isn't stopped (setClock first)");
  fixed += ms;
};

import { execFileSync } from "node:child_process";

/** Node's local time zone name, e.g. America/Denver. */
export const zone = (): string => Temporal.Now.timeZoneId();

// Node's time-zone data and the system's can disagree about a zone's offset (a DST rule change one side has and the
// other hasn't). Times people read should match the clock on their screen, so when the two differ right now, local
// times use the system's offset.
let sysOffset: { at: number; min: number | null } | null = null;
/** The system clock's UTC offset in minutes (from `date +%z`), checked at most every ten minutes; null if unknown. */
export function systemOffsetMin(now = nowMs()): number | null {
  if (sysOffset && now - sysOffset.at < 600_000) return sysOffset.min;
  let min: number | null = null;
  try {
    const m = /^([+-])(\d{2})(\d{2})$/.exec(execFileSync("date", ["+%z"], { encoding: "utf8", timeout: 2_000 }).trim());
    if (m) min = (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  } catch {}
  sysOffset = { at: now, min };
  return min;
}
/** For tests: what the system clock says, or forget it. */
export const setSystemOffset = (min: number | null | undefined) =>
  void (sysOffset = min === undefined ? null : { at: Number.POSITIVE_INFINITY, min });

let configured: string | null = null;
/** Sets the zone from config `timeZone` (an IANA name or an offset like -07:00). Throws on a zone Temporal doesn't
 *  know. */
export function setTimeZone(z: string | null | undefined): void {
  if (z) Temporal.Now.zonedDateTimeISO(z); // validates
  configured = z || null;
}

/** The zone local times are read and written in: the configured one if set, else `systemZone`. */
export function localZone(now = nowMs()): string {
  return configured ?? systemZone(now);
}

/** The zone as this machine's clock (and the agents on it) read it: the named zone, or the system's fixed offset when
 *  Node's data disagree with it right now. An agent's "resets 1am (America/Denver)" means this. */
export function systemZone(now = nowMs()): string {
  const z = zone();
  const sys = systemOffsetMin(now);
  if (sys === null) return z;
  const node = Math.round(instant(now).toZonedDateTimeISO(z).offsetNanoseconds / 60e9);
  if (node === sys) return z;
  const a = Math.abs(sys);
  return `${sys < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}

export const instant = (ms: number): Temporal.Instant => Temporal.Instant.fromEpochMilliseconds(ms);

/** An instant as UTC ISO 8601 to the millisecond: 2026-11-27T09:43:21.040Z. For logs and machine-readable output. */
export const iso = (ms: number = nowMs()): string => instant(ms).toString({ smallestUnit: "millisecond" });

/** Milliseconds in a duration: `durationMs({ days: 90 })`. Days are 24 hours here (no calendar arithmetic). */
export const durationMs = (d: Temporal.DurationLike | string): number => Temporal.Duration.from(d).total({ unit: "milliseconds" });

/** An instant in the local zone, for people to read. */
export function local(ms: number, what: "datetime" | "date" | "time" = "datetime"): string {
  const z = instant(ms).toZonedDateTimeISO(localZone());
  if (what === "date") return z.toPlainDate().toString();
  if (what === "time") return z.toPlainTime().toString({ smallestUnit: "second" });
  return `${z.toPlainDate().toString()} ${z.toPlainTime().toString({ smallestUnit: "second" })}`;
}

/** A compact UTC stamp for ids: 20261127T094321. */
export const stamp = (ms: number = nowMs()): string => iso(ms).replace(/[-:]/g, "").slice(0, 15);

/** Parses a moment someone typed or a file holds, to epoch ms; null when there's nothing there; throws on junk.
 *   1795754349270                  epoch milliseconds
 *   2026-12-01                     the start of that day, in your time zone
 *   2026-12-01T09:00               a local date and time, in your time zone
 *   2026-12-01T09:00Z / …+02:00    an exact instant
 *   P2D, PT3H                      that long from now (ISO 8601 durations) */
export function parseWhen(v: unknown, what = "date"): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (v instanceof Temporal.Instant) return v.epochMilliseconds;
  if (typeof v === "object" && v && "toISOString" in v && typeof (v as { toISOString: unknown }).toISOString === "function")
    return parseWhen((v as { toISOString: () => string }).toISOString(), what); // a Date from a YAML parser
  if (typeof v !== "string") throw new Error(`${what}: expected a date, got ${JSON.stringify(v)}`);
  const s = v.trim();
  try {
    if (/^\d+$/.test(s)) return Number(s);
    if (/^P/i.test(s)) return nowMs() + durationMs(s.toUpperCase());
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Temporal.PlainDate.from(s).toZonedDateTime(localZone()).epochMilliseconds;
    if (/(Z|[+-]\d{2}:?\d{2})(\[.*\])?$/i.test(s)) return Temporal.Instant.from(s.replace(/\[.*\]$/, "")).epochMilliseconds;
    return Temporal.PlainDateTime.from(s).toZonedDateTime(localZone()).epochMilliseconds;
  } catch {
    throw new Error(
      `${what}: expected a date (2026-12-01, 2026-12-01T09:00, an ISO instant, or a duration like P2D), got ${JSON.stringify(v)}`,
    );
  }
}

/** How long ago `ms` was, short: "just now", "12m", "5h", "3d". */
export function ago(ms: number): string {
  const m = Math.round((nowMs() - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

/** `ago` as a phrase: "just now", "12m ago". */
export const agoPhrase = (ms: number): string => {
  const a = ago(ms);
  return a === "just now" ? a : `${a} ago`;
};
