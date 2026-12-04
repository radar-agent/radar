import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { durationMs, iso, local, localZone, nowMs, parseWhen, stamp } from "../src/lib/time.ts";

test("time is Temporal: parsing every form a person or a file uses", () => {
  assert.equal(parseWhen(1795754349270), 1795754349270);
  assert.equal(parseWhen("1795754349270"), 1795754349270);
  assert.equal(parseWhen("2026-12-01T09:00:00Z"), Temporal.Instant.from("2026-12-01T09:00:00Z").epochMilliseconds);
  assert.equal(parseWhen("2026-12-01T09:00+02:00"), Temporal.Instant.from("2026-12-01T07:00Z").epochMilliseconds);
  const day = Temporal.PlainDate.from("2026-12-01").toZonedDateTime(localZone()).epochMilliseconds;
  assert.equal(parseWhen("2026-12-01"), day, "a bare date is the start of that day where you are");
  const inTwoDays = parseWhen("P2D") as number;
  assert.ok(Math.abs(inTwoDays - (nowMs() + durationMs({ days: 2 }))) < 1000);
  assert.equal(parseWhen(null), null);
  assert.throws(() => parseWhen("next tuesday-ish"), /expected a date/);
});

test("formatting: ISO for machines, local for people, compact for ids", () => {
  const ms = Temporal.Instant.from("2026-11-27T09:43:21.040Z").epochMilliseconds;
  assert.equal(iso(ms), "2026-11-27T09:43:21.040Z");
  assert.equal(stamp(ms), "20261127T094321");
  assert.match(local(ms), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(durationMs({ hours: 36 }), 129_600_000);
});

test("src/ uses Temporal, never Date (the browser UI is exempt: it can't choose its runtime)", () => {
  const offenders: string[] = [];
  for (const f of readdirSync("src", { recursive: true }) as string[]) {
    if (!f.endsWith(".ts")) continue;
    readFileSync(join("src", f), "utf8")
      .split("\n")
      .forEach((l, i) => {
        if (/\bnew Date\b|\bDate\.(now|parse|UTC)\b/.test(l.replace(/\/\/.*$/, ""))) offenders.push(`src/${f}:${i + 1}`);
      });
  }
  assert.deepEqual(offenders, []);
});

test("a configured timeZone is how times show and dates read; an agent's reset time still follows the machine's clock", async () => {
  const { setTimeZone, local, parseWhen, systemZone } = await import("../src/lib/time.ts");
  const { resetTime } = await import("../src/conductor/conductor.ts");
  const ms = Temporal.Instant.from("2026-11-28T08:03:00Z").epochMilliseconds;
  try {
    setTimeZone("-07:00");
    assert.equal(local(ms, "time"), "01:03:00", "your zone, whatever the Mac says");
    assert.equal(parseWhen("2026-11-28T09:00"), Temporal.Instant.from("2026-11-28T16:00:00Z").epochMilliseconds);
    // 01:03 on the machine's clock, wherever it is (CI runs in UTC): its 3am is two hours off, inside the 5-hour cap.
    const z = Temporal.Now.timeZoneId();
    const night = Temporal.ZonedDateTime.from(`2026-11-28T01:03[${systemZone(ms)}]`).epochMilliseconds;
    const r = resetTime(`You've hit your 5-hour limit · resets 3am (${z})`, night) as number;
    assert.equal(
      Temporal.Instant.fromEpochMilliseconds(r).toZonedDateTimeISO(systemZone(night)).hour,
      3,
      "the agent's 3am is the machine's 3am",
    );
    assert.throws(() => setTimeZone("Mars/Olympus"));
  } finally {
    setTimeZone(null);
  }
});
