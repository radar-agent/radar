// Talking to a running worker: a message waits for its next step, arrives once, on either harness; one its run
// never got to starts the next run.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { appendOutput, deliver, peek, pending, tell } from "../src/conductor/tell.ts";
import { handleHook } from "../src/hook/hook.ts";
import { leadPulse } from "../src/lead/pulse.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { nowMs, setClock } from "../src/lib/time.ts";
import { decide } from "../src/policy/policy.ts";
import { loadRole } from "../src/roles/roles.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

test("a message waits for the worker's next step and arrives once: Claude Code after a tool call, pi as a steer", () => {
  const t = createTicket(w.db, "human:me", { title: "sidebar" });
  assert.throws(() => tell(w.db, "human:me via lead", t.id, "x"), /isn't running/);
  const { epoch } = claim(w.db, "conductor", t.id, "w", 600_000);
  tell(w.db, "human:me via lead", t.id, "Put the shared parts in packages/ui, not the app.");
  assert.equal(pending(w.db, t.id).length, 1);
  const env = { RADAR_ROLE: "coder", RADAR_TICKET: t.id, RADAR_EPOCH: String(epoch) };
  const c = { home: w.home, db: w.db, log: consoleLogger("t", "off"), env };
  const claude = JSON.parse(handleHook(c, "post-tool", "claude", JSON.stringify({ tool_name: "Bash" })));
  assert.match(
    claude.hookSpecificOutput.additionalContext,
    /A message for you while you work:\n- From the lead: Put the shared parts in packages\/ui/,
  );
  assert.equal(handleHook(c, "post-tool", "claude", "{}"), "", "delivered once");
  tell(w.db, "human:me", t.id, "Also: no new dependencies.");
  const pi = JSON.parse(handleHook(c, "pre-tool", "pi", JSON.stringify({ tool: "read", input: { path: "a.ts" }, cwd: "/tmp" })));
  assert.match(pi.steer, /From the person: Also: no new dependencies\./);
  const blocked = JSON.parse(
    handleHook(c, "pre-tool", "pi", JSON.stringify({ tool: "bash", input: { command: "git push" }, cwd: "/tmp" })),
  );
  assert.equal(blocked.steer, undefined, "a refused call carries nothing");
});

test("a message its run ended before reading starts the next run; peek shows steps, output and messages", () => {
  const t = createTicket(w.db, "human:me", { title: "theme" });
  const { epoch } = claim(w.db, "conductor", t.id, "w", 600_000);
  tell(w.db, "human:me via lead", t.id, "Use the existing tokens.");
  appendOutput(w.home, t.id, epoch, "\x1b[36m▸\x1b[0m Read src/theme.ts");
  const p = peek(w, t.id);
  assert.deepEqual([p.running, p.output, p.told.length, p.told[0]?.delivered_at], [true, ["▸ Read src/theme.ts"], 1, null]);
  assert.match(String(deliver(w.db, t.id, epoch + 1, "at start")), /didn't get to read:\n- From the lead: Use the existing tokens\./);
  assert.equal(pending(w.db, t.id).length, 0);
});

test("only the lead and the person send messages; any role may peek", () => {
  const bash = (command: string) => ({ tool: "bash" as const, name: "Bash", input: { command }, cwd: "/tmp" });
  assert.equal(decide(bash('radar tell rd-1 "hi"'), loadRole(w.home, "coder"), w.home).allow, false);
  assert.equal(decide(bash('radar tell rd-1 "hi"'), loadRole(w.home, "lead"), w.home).allow, true);
  assert.equal(decide(bash("radar peek rd-1"), loadRole(w.home, "researcher"), w.home).allow, true);
});

test("Radar's own session beats its pulse through the hook, on every harness: a message in, then a tool call or a turn's end", () => {
  const log = consoleLogger("t", "off");
  const radar = { home: w.home, db: w.db, log, env: { RADAR_ROLE: "lead" } };
  setClock(Date.parse("2026-12-04T15:00:00Z"));
  for (const [harness, call] of [
    ["claude", { tool_name: "Read", tool_input: { file_path: "a.ts" } }],
    ["pi", { tool: "read", input: { path: "a.ts" }, cwd: "/tmp" }],
  ] as const) {
    setClock(nowMs() + 60_000);
    handleHook(radar, "prompt", harness, JSON.stringify({ prompt: "anything new?" }));
    assert.equal(leadPulse(w.db).asked, nowMs(), `${harness}: a message reached it`);
    setClock(nowMs() + 60_000);
    handleHook(radar, "pre-tool", harness, JSON.stringify(call));
    assert.equal(leadPulse(w.db).alive, nowMs(), `${harness}: a tool call`);
    setClock(nowMs() + 60_000);
    handleHook(radar, "stop", harness, "{}");
    assert.equal(leadPulse(w.db).alive, nowMs(), `${harness}: a turn's end`);
    setClock(nowMs() + 60_000);
    handleHook(radar, "stop", harness, JSON.stringify({ idle: true }));
    assert.notEqual(leadPulse(w.db).alive, nowMs(), `${harness}: pi's idle beat answers nothing`);
  }
  // A session you started yourself is governed as the lead, but its pulse isn't Radar's.
  const before = leadPulse(w.db);
  setClock(nowMs() + 60_000);
  handleHook({ home: w.home, db: w.db, log, env: {} }, "stop", "claude", "{}");
  assert.deepEqual(leadPulse(w.db), before);
  setClock(null);
});
