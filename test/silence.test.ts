// The silence watchdog's verdict (src/conductor/silence.ts): silence is the idle clock, but a tool call in flight gets
// its own, longer cap; a harness that can't report results gets the idle clock alone; a result that never came
// doesn't count once the agent has moved on, and a refused call is never in flight.
import assert from "node:assert/strict";
import { test } from "node:test";
import { silence } from "../src/conductor/silence.ts";
import { openDb } from "../src/data/db.ts";
import type { Call } from "../src/policy/policy.ts";
import { noteCall, noteResult } from "../src/policy/stuck.ts";

const MIN = 60_000;
const bash = (command: string): Call => ({ tool: "bash", name: "Bash", input: { command }, cwd: "/w" });
const opts = { heard: 0, idleMs: 20 * MIN, toolMs: 90 * MIN, toolEnds: true };

test("a call in flight pauses the idle clock until its own cap; its result restarts it", () => {
  const db = openDb(":memory:");
  noteCall(db, "rd-a", 1, bash("pnpm test"), false, 0);
  assert.equal(silence(db, "rd-a", 1, { ...opts, now: 40 * MIN }), null, "40 minutes in flight: waiting, not silent");
  assert.match(silence(db, "rd-a", 1, { ...opts, now: 91 * MIN })?.reason ?? "", /`pnpm test` was still running after 91 minutes/);
  assert.equal(silence(db, "rd-a", 1, { ...opts, toolMs: 0, now: 300 * MIN }), null, "workerToolMinutes 0: never");
  noteResult(db, "rd-a", 1, [bash("pnpm test")], 40 * MIN);
  assert.equal(silence(db, "rd-a", 1, { ...opts, now: 59 * MIN }), null, "the result is activity");
  assert.match(silence(db, "rd-a", 1, { ...opts, now: 61 * MIN })?.reason ?? "", /silent for 21 minutes/);
});

test("a harness that can't report results: the idle clock alone, as before", () => {
  const db = openDb(":memory:");
  noteCall(db, "rd-a", 1, bash("pnpm test"), false, 0);
  const s = silence(db, "rd-a", 1, { ...opts, toolEnds: false, now: 21 * MIN });
  assert.match(s?.reason ?? "", /silent for 21 minutes/);
  assert.equal(s?.payload.tool, undefined);
});

test("a result that never came isn't waited on once the agent has moved on; a refused call is never in flight", () => {
  const db = openDb(":memory:");
  noteCall(db, "rd-a", 1, bash("pnpm lint"), false, 0); // its result was missed
  noteCall(db, "rd-a", 1, bash("git status"), false, 5 * MIN);
  noteResult(db, "rd-a", 1, [bash("git status")], 5 * MIN);
  assert.match(silence(db, "rd-a", 1, { ...opts, now: 26 * MIN })?.reason ?? "", /silent for 21 minutes/);
  noteCall(db, "rd-a", 1, bash("git push --force"), true, 30 * MIN);
  assert.match(silence(db, "rd-a", 1, { ...opts, now: 51 * MIN })?.reason ?? "", /silent for 21 minutes/);
});

test("parallel calls: one coming back leaves the other in flight", () => {
  const db = openDb(":memory:");
  noteCall(db, "rd-a", 1, bash("pnpm test"), false, 0);
  noteCall(db, "rd-a", 1, bash("pnpm build"), false, 1000);
  noteResult(db, "rd-a", 1, [bash("pnpm build")], 2 * MIN);
  assert.equal(silence(db, "rd-a", 1, { ...opts, now: 40 * MIN }), null);
  assert.match(silence(db, "rd-a", 1, { ...opts, now: 91 * MIN })?.reason ?? "", /`pnpm test`/);
});
