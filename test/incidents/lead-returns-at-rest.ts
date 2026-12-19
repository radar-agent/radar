import assert from "node:assert/strict";
import { limitChecks } from "../../src/conductor/limit-check.ts";
import { RETURN_WHY } from "../../src/lead/sessions.ts";
import type { Incident } from "../sim.ts";

const LIMIT = "You've hit your 5-hour limit · resets 11pm (UTC)";
const limitLine = { type: "assistant", isApiErrorMessage: true, message: { role: "assistant", content: [{ type: "text", text: LIMIT }] } };

const switches = (sim: Parameters<Incident["run"]>[0]) =>
  (
    sim.db.prepare("SELECT at, payload FROM events WHERE kind = 'lead_switched' ORDER BY seq").all() as { at: number; payload: string }[]
  ).map((r) => ({ at: r.at, ...(JSON.parse(r.payload) as { from: string; to: string; why: string }) }));

// A lead on its fallback goes back once the limit is shown gone, when its hooks show it at rest, whatever its tab
// looks like: a harness whose tab always reads as working, or redraws a clock, still ends its turns through its hook.
export default {
  id: "lead-returns-at-rest",
  incident:
    "2026-12-17 23:02 and 2026-12-18 06:12: a limit check on Claude Code went through, and Radar stayed on Grok Build for hours after, until the person restarted it; waiting for a still tab that never came, it said nothing about why.",
  start: {
    start: "2026-12-17T22:30:00Z",
    routes: { lead: ["claude/subscription/opus@high", "grok/cursor/auto-smart"] },
    catalog: { models: { "grok/cursor/auto-smart": { enabled: true } } },
  },
  async run(sim) {
    let limited = true;
    const real = limitChecks.run;
    limitChecks.run = async () => (limited ? { ok: false, why: LIMIT } : { ok: true, why: "OK" });
    try {
      const lead = sim.lead();
      lead.sessions.start();
      await lead.run("10s");
      lead.claudeWrites(limitLine);
      await lead.run("10s");
      assert.equal(lead.sessions.current?.harness, "grok", "the limit moves the lead to its fallback");

      // Grok's tab, as the multiplexer reads it: never "idle", and its status line redraws a clock every look.
      lead.tab.status = "working";
      const drawn = lead.tab.screen.bind(lead.tab);
      lead.tab.screen = async () => `${await drawn()}\n  auto-smart · ${new Date(sim.now()).toISOString().slice(11, 19)}`;

      // News reaches it now and then; it answers and its turn ends, through its hooks.
      const news = async () => {
        await lead.tab.run("p-lead", "[conductor] 2 updates waiting: radar events");
      };
      await news();
      await lead.run("31m", "30s");
      assert.equal(lead.sessions.current?.harness, "grok", "still limited: it stays");

      // The limit resets. The next poll's check goes through; a message has just reached it and it's still working.
      limited = false;
      lead.stopsAnswering();
      await news();
      await lead.run("6m", "30s");
      assert.equal(sim.count("limit_lifted"), 1, "the check went through");
      assert.equal(switches(sim).length, 1, "never switched in the middle of a turn");

      // Its turn ends. Half a minute later, at rest by its hooks, it goes back.
      lead.answersAgain();
      await news();
      const ended = sim.now();
      await lead.run("2m", "10s");
      const back = switches(sim)[1];
      assert.ok(back, "at rest by its hooks, it goes back, though its tab never looked still");
      assert.equal(back.to, "claude/subscription/opus@high");
      assert.equal(back.why, RETURN_WHY);
      assert.ok(back.at - ended >= 30_000 && back.at - ended < 60_000, "once its turn has been over for LEAD_QUIET_MS");
      assert.equal(lead.sessions.current?.harness, "claude");
    } finally {
      limitChecks.run = real;
    }
  },
} satisfies Incident;
