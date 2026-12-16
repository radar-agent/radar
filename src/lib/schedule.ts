// When something recurring is due (a plugin's job, a flow's trigger): `every` (a duration such as `6h` or `7d`, or `day`,
// `weekday`, `week`, or a day's name such as `friday`), `at` (`HH:MM`, in Radar's time zone (`timeZone`, else the system's); 09:00 when a day is
// named without one), or `cron` (five fields:
// minute hour day-of-month month day-of-week, with `*`, lists, ranges and steps). Times are the person's zone's.
import { localZone } from "./time.ts";

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

export type Schedule = { every?: string | undefined; at?: string | undefined; cron?: string | undefined };

const AT = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DURATION = /^(\d+)\s*(m|min|h|d|w)$/;

/** One cron field's values, or null when it doesn't read. */
function field(f: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of f.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[4] ? Number(m[4]) : 1;
    const a = m[1] === "*" ? lo : Number(m[2]);
    const b = m[1] === "*" ? hi : m[3] !== undefined ? Number(m[3]) : m[4] ? hi : a;
    if (a < lo || b > hi || a > b || step < 1) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

type Cron = { min: Set<number>; hour: Set<number>; dom: Set<number>; mon: Set<number>; dow: Set<number>; domAny: boolean; dowAny: boolean };

function parseCron(s: string): Cron | null {
  const f = s.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, mon, dow] = [
    field(f[0] as string, 0, 59),
    field(f[1] as string, 0, 23),
    field(f[2] as string, 1, 31),
    field(f[3] as string, 1, 12),
    field((f[4] as string).replace(/\b7\b/g, "0"), 0, 6),
  ];
  if (!min || !hour || !dom || !mon || !dow) return null;
  return { min, hour, dom, mon, dow, domAny: f[2] === "*", dowAny: f[4] === "*" };
}

/** What's wrong with a schedule, or null. */
export function scheduleProblem(s: Schedule): string | null {
  if (s.cron) {
    if (s.every || s.at) return "cron, or every and at, not both";
    return parseCron(s.cron) ? null : `cron ${s.cron} isn't five fields Radar reads (minute hour day month weekday)`;
  }
  if (!s.every && !s.at) return "say when: every, at or cron";
  if (s.at && !AT.test(s.at)) return `at ${s.at} isn't HH:MM`;
  if (s.every) {
    const e = s.every.toLowerCase();
    if (DURATION.test(e)) return s.at && !/d|w$/.test(e) ? `at only goes with an every of days or weeks` : null;
    if (!["day", "weekday", "week", ...DAYS].includes(e))
      return `every ${s.every} isn't a duration (6h, 7d) or day, weekday, week, or a day's name`;
  }
  return null;
}

const minutes = (unit: string) => ({ m: 1, min: 1, h: 60, d: 1440, w: 10080 })[unit] ?? 0;

/** The first time after `afterMs` the schedule falls due, in ms; `anchorMs` is where a plain duration counts from (the
 *  last run, or when the job was first seen). Null for a schedule that doesn't read. */
export function nextDue(s: Schedule, afterMs: number, anchorMs = afterMs, tz = localZone(afterMs)): number | null {
  if (scheduleProblem(s)) return null;
  const at = s.at ? (AT.exec(s.at) as RegExpExecArray) : null;
  const e = s.every?.toLowerCase();
  const dur = e ? DURATION.exec(e) : null;
  if (dur && !at) {
    const step = Number(dur[1]) * minutes(dur[2] as string) * 60_000;
    if (step <= 0) return null;
    let t = anchorMs + step;
    while (t <= afterMs) t += step;
    return t;
  }
  // Walk forward minute by minute through candidate days: a cron, or every day/weekday/week/<day> at a time.
  const cron = s.cron ? parseCron(s.cron) : null;
  const start = Temporal.Instant.fromEpochMilliseconds(afterMs)
    .toZonedDateTimeISO(tz)
    .with({ second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 })
    .add({ minutes: 1 });
  const anchorDay = Temporal.Instant.fromEpochMilliseconds(anchorMs).toZonedDateTimeISO(tz).toPlainDate();
  const dayOk = (d: Temporal.ZonedDateTime): boolean => {
    if (cron) {
      const dom = cron.dom.has(d.day);
      const dow = cron.dow.has(d.dayOfWeek % 7);
      const day = cron.domAny || cron.dowAny ? dom && dow : dom || dow;
      return cron.mon.has(d.month) && day;
    }
    if (!e || e === "day") return true;
    if (e === "weekday") return d.dayOfWeek <= 5;
    if (e === "week") return d.dayOfWeek === anchorDay.dayOfWeek;
    if (DAYS.includes(e)) return d.dayOfWeek === DAYS.indexOf(e) + 1;
    if (dur) {
      const days = (Number(dur[1]) * minutes(dur[2] as string)) / 1440;
      const since = anchorDay.until(d.toPlainDate(), { largestUnit: "days" }).days;
      return since > 0 && since % Math.max(1, Math.round(days)) === 0;
    }
    return false;
  };
  for (let day = 0; day < 400; day++) {
    const d = start.add({ days: day });
    if (!dayOk(d)) continue;
    const times = cron
      ? [...cron.hour].sort((a, b) => a - b).flatMap((h) => [...cron.min].sort((a, b) => a - b).map((m) => [h, m] as const))
      : [[Number(at?.[1] ?? 9), Number(at?.[2] ?? 0)] as const];
    for (const [h, m] of times) {
      const ms = d.with({ hour: h, minute: m }).epochMilliseconds;
      if (ms > afterMs) return ms;
    }
  }
  return null;
}

/** The schedule in words, for `radar plugin jobs`. */
export function scheduleWords(s: Schedule): string {
  if (s.cron) return `cron ${s.cron}`;
  return [s.every ? `every ${s.every}` : "every day", s.at ? `at ${s.at}` : ""].filter(Boolean).join(" ");
}
