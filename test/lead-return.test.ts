// The lead's way back and its typing, in parts: reading an agent's input box, what Grok Build records of what was typed
// into it, and the invariant that catches a lead left on its fallback (test/incidents/lead-stays-on-fallback.ts replays
// the whole of it).
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { resumeWorkers } from "../src/conductor/conductor.ts";
import { event } from "../src/data/db.ts";
import { grokPromptHistory, grokTyped } from "../src/harness/grok/index.ts";
import { promptBox } from "../src/harness/kit.ts";
import { ADAPTERS } from "../src/harness/registry.ts";
import { checkInvariants } from "../src/invariants/invariants.ts";
import { hasDraft } from "../src/lead/deliver.ts";
import { Sim } from "./sim.ts";

const box = (input: string, above: string[] = []) =>
  ["Radar", ...above, "╭──────────────────────╮", `│ > ${input.padEnd(20)} │`, "╰──────────────────────╯", "  ? for shortcuts"].join("\n");

test("an agent's input box, read bottom up: empty (a placeholder too), a draft, a menu; the person's earlier messages above it aren't a draft", () => {
  const tui = promptBox();
  assert.equal(tui.input(box("")), "");
  assert.equal(tui.input(box('Try "fix the failing test"')), "", "a placeholder is an empty box");
  assert.equal(tui.input(box("half a thought")), "half a thought");
  assert.equal(tui.input(box("", ["> What's blocking the catalog stream?", "● Nothing: two are running."])), "", "history isn't the box");
  assert.equal(tui.input("Do you want to proceed?\n❯ 1. Yes\n  2. No"), "1. Yes", "a menu reads as text: nothing is typed into a question");
  assert.equal(tui.input("Radar\nloading…"), null, "no box on the screen");
  assert.ok(hasDraft(box("[conductor] 3 updates waiting: radar events")), "Radar's own stuck line is a draft to everyone else");
  for (const a of ADAPTERS) assert.ok(a.tui && typeof a.tui.input === "function" && a.tui.submit, `${a.name} says how its input box reads`);
});

test("an input box read with its styling: text drawn faint is the TUI's own suggestion, an empty box; typed text isn't", () => {
  const tui = promptBox();
  const line = (rest: string) =>
    [
      "Radar",
      "\x1b[0m────────",
      `\x1b[0m\x1b[38;2;153;153;153m❯ \x1b[0m${rest}\r`,
      "────────",
      "\x1b[2m  ? for shortcuts\x1b[0m",
      "\x1b[0m",
    ].join("\n");
  assert.equal(tui.input(line("\x1b[2mrun the tests again\x1b[0m")), "", "a dim suggestion is an empty box");
  assert.ok(!hasDraft(line("\x1b[2mrun the tests again\x1b[0m")));
  assert.equal(tui.input(line("\x1b[1;2mrun the tests\x1b[22m")), "", "faint with bold is still faint");
  assert.equal(tui.input(line("half a thought")), "half a thought", "typed text");
  assert.equal(tui.input(line("\x1b[38;2;2;2;2mhalf a thought\x1b[0m")), "half a thought", "a 2 inside an extended colour isn't faint");
  assert.equal(tui.input(line("\x1b[2mfix\x1b[0m the build")), "fix the build", "anything typed makes it a draft");
  assert.equal(tui.input(line("\x1b]8;;https://x.test\x07link\x1b]8;;\x07")), "link", "other escapes are dropped");
});

test("what was typed into Grok Build's sessions in a folder, since a time, from its prompt history", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-grok-typed-"));
  try {
    const env = { GROK_HOME: join(dir, "grok") };
    const f = grokPromptHistory("/Users/someone/.radar", env);
    assert.equal(f, join(dir, "grok", "sessions", "%2FUsers%2Fsomeone%2F.radar", "prompt_history.jsonl"));
    mkdirSync(dirname(f), { recursive: true });
    const line = (at: string, prompt: string, bash = false) =>
      appendFileSync(f, `${JSON.stringify({ timestamp: at, session_id: "s-1", prompt, is_bash: bash })}\n`);
    line("2026-12-04T10:00:00.000Z", "before this session");
    line("2026-12-04T10:05:00.000Z", "Hold the sidebar until Friday.");
    line("2026-12-04T10:06:00.000Z", "git status", true);
    appendFileSync(f, "{not json\n");
    assert.deepEqual(
      grokTyped("/Users/someone/.radar", { since: Date.parse("2026-12-04T10:01:00Z"), env }).map((t) => t.text),
      ["Hold the sidebar until Friday.", "!git status"],
    );
    assert.deepEqual(grokTyped("/elsewhere", { since: 0, env }), [], "another folder's history isn't read");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lead-returns-after-reset: a lead still on its fallback ten minutes after its connection was shown usable again", async () => {
  const sim = new Sim({
    start: "2026-12-04T08:00:00Z",
    routes: { lead: ["claude/subscription/opus@high", "grok/cursor/grok-build"] },
    catalog: { models: { "grok/cursor/grok-build": { enabled: true } } },
  });
  try {
    // Outside Herdr there's no tab to see a quiet moment in, so this lead never goes back by itself.
    const lead = sim.lead({ herdr: false });
    lead.sessions.start();
    lead.claudeWrites({
      type: "assistant",
      isApiErrorMessage: true,
      message: { role: "assistant", content: [{ type: "text", text: "You've hit your 5-hour limit · resets 8:30am (UTC)" }] },
    });
    await lead.run("6s");
    assert.equal(lead.sessions.current?.harness, "grok");
    sim.advance("40m");
    resumeWorkers(sim.db, "human:sim", "claude/subscription");
    sim.advance("9m");
    assert.deepEqual(checkInvariants(sim.db, 0, ["lead-returns-after-reset"]), [], "within ten minutes: not yet");
    sim.advance("2m");
    const [v] = checkInvariants(sim.db, 0, ["lead-returns-after-reset"]);
    assert.match(
      v?.what ?? "",
      /still on grok\/cursor\/grok-build .* ten minutes after claude\/subscription was shown usable again \(limit_lifted/,
    );
    // The hourly watcher, looking at the last hour only: the stop was long before, the deadline inside it.
    assert.equal(
      checkInvariants(sim.db, sim.now() - 3_600_000, ["lead-returns-after-reset"]).length,
      1,
      "a stop long before the window still counts by its deadline",
    );
    assert.equal(
      checkInvariants(sim.db, sim.now(), ["lead-returns-after-reset"]).length,
      0,
      "a deadline before the window isn't reported again",
    );
  } finally {
    sim.close();
  }
});

test("lead-returns-after-reset: a run that began before the lead's stop and ended well after it shows nothing; one that began after does", async () => {
  const sim = new Sim({
    start: "2026-12-13T22:00:00Z",
    routes: { lead: ["claude/subscription/opus", "pi/openrouter/deepseek/deepseek-v4.1-flash@high"] },
  });
  try {
    const LOST = "Not logged in · Please run /login";
    sim.leadStarts("s-1", "claude/subscription/opus");
    sim.advance("3m");
    event(sim.db, "agent:lead", "agent_exit", null, {
      code: 1,
      ms: 0,
      usd: 0,
      quick: false,
      why: LOST,
      account: "claude/subscription",
      route: "claude/subscription/opus",
      lead: true,
    });
    sim.leadSwitched("claude/subscription/opus", "pi/openrouter/deepseek/deepseek-v4.1-flash@high", LOST);
    sim.leadStarts("s-2", "pi/openrouter/deepseek/deepseek-v4.1-flash@high");
    // A worker on the same connection, started seventeen minutes before the login was lost, ends well just after.
    sim.advance("15s");
    const worker = { code: 0, usd: 2, quick: false, account: "claude/subscription", route: "claude/subscription/opus@medium" };
    event(sim.db, "agent:worker-rd-1", "agent_exit", null, { ...worker, ms: 17 * 60_000 });
    sim.advance("15m");
    assert.deepEqual(checkInvariants(sim.db, 0, ["lead-returns-after-reset"]), [], "the run from before the stop shows nothing");
    // A run that starts after the stop and ends well does show it.
    sim.advance("1m");
    event(sim.db, "agent:worker-rd-2", "agent_exit", null, { ...worker, ms: 60_000 });
    sim.advance("11m");
    const [v] = checkInvariants(sim.db, 0, ["lead-returns-after-reset"]);
    assert.match(v?.what ?? "", /after claude\/subscription was shown usable again \(a run on it got going/);
  } finally {
    sim.close();
  }
});
