// The lead keeps going: a usage limit mid-conversation is read from the session's own file, and the next session gets
// the conversation so far.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { downIn, messageOf, sessionFile, summarize, Tail, watchSession } from "../src/lead/fallback.ts";
import { iso, nowMs, systemZone } from "../src/lib/time.ts";

const claudeUser = (text: string) => ({ type: "user", message: { role: "user", content: text } });
const claudeSays = (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const claudeLimit = {
  type: "assistant",
  isApiErrorMessage: true,
  message: { role: "assistant", content: [{ type: "text", text: "You've hit your 5-hour limit · resets 3pm (America/Los_Angeles)" }] },
};
const piLimit = {
  type: "message",
  message: {
    role: "assistant",
    content: [],
    stopReason: "error",
    errorMessage: "402: Insufficient credits. Add more using https://openrouter.ai/settings/credits",
  },
};

test("a usage limit or lost login in the session's file stops it; an ordinary reply about limits doesn't", () => {
  assert.equal(
    downIn([claudeUser("hi"), claudeSays("Your weekly limit resets Thursday, by the way.")]),
    null,
    "the model talking about limits isn't the harness failing",
  );
  assert.match(String(downIn([claudeUser("hi"), claudeLimit])), /5-hour limit/);
  assert.match(String(downIn([piLimit])), /Insufficient credits/);
  assert.equal(
    downIn([{ type: "message", message: { role: "assistant", stopReason: "error", errorMessage: "500: upstream timeout" } }]),
    null,
    "an outage isn't the agent being down",
  );
  assert.deepEqual(messageOf({ type: "summary" }), null);
});

test("the carry-over is the conversation's last turns, without tool output, failures or Radar's own notes", () => {
  const lines = [
    claudeUser("Let's plan the Design system work on the trunk."),
    claudeSays("Here's a plan: theme first, then the sidebar."),
    claudeUser("<command-message>tool result</command-message>"),
    claudeUser("[ruling check] This may be a standing ruling"),
    claudeUser("[conductor] 2 things need you: rd-x came back."),
    claudeUser("Sidebar first, actually."),
    claudeLimit,
  ];
  const s = summarize(lines);
  assert.match(s, /^The person: Let's plan[\s\S]*You: Here's a plan[\s\S]*The person: Sidebar first, actually\.$/);
  assert.doesNotMatch(s, /tool result|standing ruling|5-hour/);
  const long = Array.from({ length: 40 }, (_, i) => claudeSays(`turn ${i} ${"x".repeat(400)}`));
  const clipped = summarize(long, 3000);
  assert.ok(clipped.length <= 3000 && clipped.includes("turn 39") && !clipped.includes("turn 0 "), "the latest turns, within the budget");
});

test("each harness's session file is found, and only what's new is read", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-lead-"));
  try {
    const env = { CLAUDE_CONFIG_DIR: join(dir, "claude"), PI_CODING_AGENT_DIR: join(dir, "pi") };
    assert.equal(sessionFile("claude", "/Users/me/.radar", "abc", env), join(dir, "claude", "projects", "-Users-me--radar", "abc.jsonl"));
    const piDir = join(dir, "pi", "sessions", "--Users-me-.radar--");
    mkdirSync(piDir, { recursive: true });
    writeFileSync(join(piDir, "2026-11-30T20-00-00_xyz.jsonl"), "");
    assert.equal(sessionFile("pi", "/Users/me/.radar", "xyz", env), join(piDir, "2026-11-30T20-00-00_xyz.jsonl"));
    const f = join(dir, "s.jsonl");
    writeFileSync(f, `${JSON.stringify(claudeUser("old"))}\n`);
    const t = new Tail(() => f);
    assert.equal(t.read().length, 1);
    appendFileSync(f, `${JSON.stringify(claudeLimit)}\n{"partial":`);
    const fresh = t.read();
    assert.equal(fresh.length, 1, "only the new line; a half-written one waits");
    assert.ok(downIn(fresh));
    assert.equal(t.all().length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Codex names its own session: the lead's is the first rollout begun in its folder after it started, and a failed turn in it stops it", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-lead-codex-"));
  try {
    const env = { CODEX_HOME: join(dir, "codex") };
    const cwd = join(dir, "lead");
    mkdirSync(cwd);
    const start = nowMs();
    // Where codex-cli writes it: $CODEX_HOME/sessions/YYYY/MM/DD (the machine's date)/rollout-<time>-<thread id>.jsonl,
    // its first line the session's meta (when, and in which folder).
    const d = Temporal.Instant.fromEpochMilliseconds(start).toZonedDateTimeISO(systemZone(start));
    const folder = join(dir, "codex", "sessions", String(d.year), String(d.month).padStart(2, "0"), String(d.day).padStart(2, "0"));
    mkdirSync(folder, { recursive: true });
    const rollout = (id: string, at: number, where: string) => {
      const f = join(folder, `rollout-2026-12-03T20-04-00-${id}.jsonl`);
      writeFileSync(
        f,
        `${JSON.stringify({ timestamp: iso(at), type: "session_meta", payload: { id, timestamp: iso(at), cwd: where, originator: "codex-tui", cli_version: "0.172.0" } })}\n`,
      );
      return f;
    };
    rollout("0001-before", start - 60_000, cwd);
    rollout("0002-elsewhere", start + 1000, join(dir, "another-repo"));
    const ours = rollout("0003-ours", start + 2000, cwd);
    rollout("0004-later", start + 5000, cwd);
    assert.equal(sessionFile("codex", cwd, "an-id-codex-never-took", env, start), ours, "the first begun here since the lead started");
    assert.equal(sessionFile("codex", cwd, "x", env, start + 10_000), null, "none begun since");
    assert.equal(sessionFile("codex", cwd, "x", env), null, "without when it started, none");

    const say = (role: string, text: string, kinds: string[]) => ({
      timestamp: iso(start),
      type: "response_item",
      payload: {
        type: "message",
        role,
        content: [{ type: role === "user" ? "input_text" : "output_text", text }],
        internal_chat_message_metadata_passthrough: { content_item_kinds: kinds },
      },
    });
    const lines = [
      say("user", "<environment_context><cwd>/Users/me/.radar</cwd></environment_context>", ["environments.environment_context"]),
      say("user", "Plan the sidebar first.", ["user.text"]),
      say("assistant", "Sidebar first, then the theme.", ["assistant.text"]),
      {
        timestamp: iso(start),
        type: "event_msg",
        payload: { type: "task_complete", error: { message: "You've hit your usage limit. Try again at 9:41 PM." } },
      },
    ];
    appendFileSync(ours, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    const tail = watchSession("codex", cwd, "x", start, env);
    const read = tail.read();
    assert.match(String(downIn(read, "codex")), /usage limit/, "the failed turn says the agent is down");
    assert.match(String(downIn(read)), /usage limit/, "read without naming the harness too");
    assert.equal(downIn(read.slice(0, 3), "codex"), null);
    const s = summarize(tail.all(), 6000, "codex");
    assert.equal(
      s,
      "The person: Plan the sidebar first.\n\nYou: Sidebar first, then the theme.",
      "the carry-over has what was said, not Codex's own context",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Claude Code pausing an interactive session at a limit is the agent down; its other notes aren't", async () => {
  const { claudeMessage } = await import("../src/harness/claude/index.ts");
  const { resetTime } = await import("../src/harness/down.ts");
  const paused = { type: "system", subtype: "informational", content: "Usage limit reached · set to continue automatically at 5:30pm" };
  const grace = {
    type: "user",
    isMeta: true,
    message: { role: "user", content: "[Usage limit reached; a short grace allowance remains.]" },
  };
  const note = { type: "system", subtype: "informational", content: "Conversation compacted" };
  assert.deepEqual(claudeMessage(paused), { role: "assistant", text: paused.content, failed: true });
  assert.match(String(downIn([claudeUser("hi"), paused], "claude")), /continue automatically/);
  assert.equal(downIn([grace], "claude"), null, "the grace note lets the turn finish");
  assert.equal(downIn([note], "claude"), null, "only the pause at a limit is the agent down, not every system note");
  const now = Date.parse("2026-12-04T12:00:00Z");
  const at = resetTime("Usage limit reached · set to continue automatically at 5:30pm (UTC)", now);
  assert.equal(at, Date.parse("2026-12-04T17:30:00Z"), "the pause says when it resets");
});

test("a silent lead with no other configuration keeps its session: stopping it would only end the conversation", async () => {
  const { Sim } = await import("./sim.ts");
  const { limitChecks } = await import("../src/conductor/limit-check.ts");
  const sim = new Sim({ start: "2026-12-04T15:00:00Z", routes: { lead: ["claude/subscription/opus@high"] } });
  const real = limitChecks.run;
  limitChecks.run = async () => ({ ok: false, why: "request failed" });
  try {
    const lead = sim.lead();
    lead.sessions.start();
    await lead.run("10s");
    lead.stopsAnswering();
    lead.tab.personTypes("Anything new?");
    await lead.tab.keys("p-lead", ["enter"]);
    assert.equal(await lead.run("15m", "10s"), null, "still running");
    assert.equal(lead.sessions.current?.harness, "claude");
    assert.equal(sim.count("lead_switched"), 0);
  } finally {
    limitChecks.run = real;
    sim.close();
  }
});

test("a way back that waits on the session longer than LEAD_RETURN_WAIT_MS says once what it waits on", async () => {
  const { Sim } = await import("./sim.ts");
  const { limitChecks } = await import("../src/conductor/limit-check.ts");
  const { LEAD_RETURN_WAIT_MS } = await import("../src/lead/sessions.ts");
  const sim = new Sim({
    start: "2026-12-17T22:30:00Z",
    routes: { lead: ["claude/subscription/opus@high", "grok/cursor/auto-smart"] },
    catalog: { models: { "grok/cursor/auto-smart": { enabled: true } } },
  });
  let limited = true;
  const real = limitChecks.run;
  limitChecks.run = async () =>
    limited ? { ok: false, why: "You've hit your 5-hour limit · resets 11pm (UTC)" } : { ok: true, why: "OK" };
  try {
    const lead = sim.lead();
    lead.sessions.start();
    await lead.run("10s");
    lead.claudeWrites(claudeLimit);
    await lead.run("10s");
    assert.equal(lead.sessions.current?.harness, "grok");
    await lead.run("31m", "30s");
    // Its tab reads as working, as a harness's can for a long turn (so it isn't taken for stalled).
    lead.tab.status = "working";
    const drawn = lead.tab.screen.bind(lead.tab);
    lead.tab.screen = async () => `${await drawn()}\n  ${new Date(sim.now()).toISOString().slice(11, 19)}`;
    // The limit is gone, but a message reached the session and its turn hasn't ended since.
    limited = false;
    lead.stopsAnswering();
    await lead.tab.run("p-lead", "[conductor] 2 updates waiting: radar events");
    await lead.run("20m", "30s");
    assert.equal(sim.count("lead_switched"), 1, "never switched in the middle of a turn");
    const waits = sim.db.prepare("SELECT at, payload FROM events WHERE kind = 'lead_return_waiting'").all() as {
      at: number;
      payload: string;
    }[];
    assert.equal(waits.length, 1, "said once");
    const w = JSON.parse(waits[0]?.payload ?? "{}") as { to: string; since: number; why: string };
    assert.equal(w.to, "claude/subscription/opus@high");
    assert.match(w.why, /working/);
    assert.ok((waits[0]?.at ?? 0) - w.since >= LEAD_RETURN_WAIT_MS);
  } finally {
    limitChecks.run = real;
    sim.close();
  }
});
