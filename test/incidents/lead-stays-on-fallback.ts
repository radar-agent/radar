import assert from "node:assert/strict";
import { limitChecks } from "../../src/conductor/limit-check.ts";
import { FIRST_MESSAGE, RETURN_WHY } from "../../src/lead/sessions.ts";
import type { Incident } from "../sim.ts";

const LIMIT = "You've hit your 5-hour limit · resets 5:30pm (UTC)";
const said = (role: "user" | "assistant", text: string) => ({
  type: role,
  message: role === "user" ? { role, content: text } : { role, content: [{ type: "text", text }] },
});
const limitLine = { type: "assistant", isApiErrorMessage: true, message: { role: "assistant", content: [{ type: "text", text: LIMIT }] } };

const switches = (sim: Parameters<Incident["run"]>[0]) =>
  (
    sim.db.prepare("SELECT at, payload FROM events WHERE kind = 'lead_switched' ORDER BY seq").all() as { at: number; payload: string }[]
  ).map((r) => ({ at: r.at, ...(JSON.parse(r.payload) as { from: string; to: string; why: string }) }));

// The shape of what happened (times and words invented): Claude's limit held claude/subscription until its reset; the
// lead moved to Grok Build a few minutes in; nothing happened at the reset, and the person restarted the lead by hand
// over half an hour later. Now it looks every five minutes, proves the limit gone with a check of its own, waits for a
// quiet moment (never while the person has text in the box), and goes back into the conversation it had.
export default {
  id: "lead-stays-on-fallback",
  incident:
    "2026-12-04: Radar fell back from Claude Code to Grok Build at a 5-hour limit and stayed there for over half an hour after the reset, until the person restarted it by hand; nothing ever checked whether its first configuration was back.",
  start: {
    start: "2026-12-04T17:00:00Z",
    routes: { lead: ["claude/subscription/opus@high", "grok/cursor/grok-build"] },
    catalog: { models: { "grok/cursor/grok-build": { enabled: true } } },
  },
  async run(sim) {
    let limited = true;
    const checks: number[] = [];
    const real = limitChecks.run;
    limitChecks.run = async () => {
      checks.push(sim.now());
      return limited ? { ok: false, why: LIMIT } : { ok: true, why: "OK" };
    };
    try {
      const lead = sim.lead();
      lead.sessions.start();
      assert.equal(lead.sessions.current?.harness, "claude");
      await lead.run("10s");
      assert.deepEqual(lead.tab.sent, [FIRST_MESSAGE], "the new session gets its first message");
      const claudeSession = lead.sessions.current?.id as string;

      lead.claudeWrites(said("user", "Let's plan the theme work for the catalog."));
      lead.claudeWrites(said("assistant", "Theme first, then the sidebar."));
      sim.advance("4m");
      lead.claudeWrites(limitLine);
      await lead.run("10s");
      assert.equal(lead.sessions.current?.harness, "grok", "the limit moves the lead to its next configuration");
      assert.equal(switches(sim).length, 1);
      assert.match(
        lead.tab.sent[1] ?? "",
        /^\[radar\] Your last session ran on claude\/subscription\/opus@high[\s\S]*Theme first, then the sidebar/,
      );

      lead.grokTyped(lead.tab.sent[1] as string); // Radar's own first message there: not carried back
      sim.advance("1m");
      lead.grokTyped("Hold the sidebar until Friday.");
      lead.grokTyped("[conductor] 2 updates waiting: radar events");

      // The hold lasts until the reset (17:30). Polls before it see Claude held; the first after it checks the limit,
      // which is still in force: no switch.
      await lead.run("31m", "30s");
      assert.equal(lead.sessions.current?.harness, "grok", "still held, or the check still meets the limit: no switch");
      assert.equal(checks.length, 1, "one check, at the first poll after the reset: the lead is never the probe");
      assert.equal(sim.count("limit_lifted"), 0);

      // The limit is gone. The next poll's check goes through, but the person has text in the box.
      limited = false;
      lead.tab.personTypes("half a th");
      await lead.run("6m", "30s");
      assert.equal(checks.length, 2);
      assert.equal(sim.count("limit_lifted"), 1, "the passing check is recorded, and lifts the hold for workers too");
      assert.equal(lead.sessions.current?.harness, "grok", "never switched out from under the person's draft");
      assert.equal(switches(sim).length, 1);

      lead.tab.personTypes("");
      const lifted = (sim.db.prepare("SELECT at FROM events WHERE kind = 'limit_lifted'").get() as { at: number }).at;
      await lead.run("1m", "10s");
      const back = switches(sim)[1];
      assert.ok(back, "at the next quiet moment it goes back");
      assert.equal(back.from, "grok/cursor/grok-build");
      assert.equal(back.to, "claude/subscription/opus@high");
      assert.equal(back.why, RETURN_WHY);
      assert.ok(back.at - lifted < 5 * 60_000, "within one five-minute poll of the proof");
      assert.equal(lead.sessions.current?.harness, "claude");
      assert.equal(lead.sessions.current?.id, claudeSession, "into the conversation it had before the fallback");
      assert.equal(lead.sessions.current?.resumed, true);
      assert.equal(lead.child.flag("--resume"), claudeSession);

      await lead.run("10s");
      const carried = lead.tab.sent.at(-1) ?? "";
      assert.match(carried, /^\[radar\] Back on claude\/subscription\/opus@high \(preferred configuration available again\)/);
      assert.match(carried, /Hold the sidebar until Friday\./, "what the person typed on Grok Build is carried back");
      assert.doesNotMatch(carried, /\[conductor\]|Your last session ran on/, "Radar's own lines aren't");
    } finally {
      limitChecks.run = real;
    }
  },
} satisfies Incident;
