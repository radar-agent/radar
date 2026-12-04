import assert from "node:assert/strict";
import { FIRST_MESSAGE } from "../../src/lead/sessions.ts";
import type { Incident } from "../sim.ts";

const said = (role: "user" | "assistant", text: string) => ({
  type: role,
  message: role === "user" ? { role, content: text } : { role, content: [{ type: "text", text }] },
});
// What an interactive Claude Code session writes at a usage limit now (times and words of the conversation invented):
// no failed model call and no exit. It adds a note of its own to the conversation (a grace allowance to finish the
// turn), lets the turn end, then pauses with a system line, and waits to continue by itself at the reset.
const grace = {
  type: "user",
  isMeta: true,
  message: { role: "user", content: "[Usage limit reached; a short grace allowance remains, then this turn is cut off without warning.]" },
};
const paused = {
  type: "system",
  subtype: "informational",
  isMeta: false,
  content: "Usage limit reached · set to continue automatically at 5:30pm",
};

const switches = (sim: Parameters<Incident["run"]>[0]) =>
  (sim.db.prepare("SELECT payload FROM events WHERE kind = 'lead_switched' ORDER BY seq").all() as { payload: string }[]).map(
    (r) => JSON.parse(r.payload) as { from: string; to: string; why: string },
  );

export default {
  id: "lead-paused-at-limit",
  incident:
    "2026-12-04: Claude Code's usage limit paused Radar's own session (\"set to continue automatically at 2:10pm\") instead of failing a model call or exiting, so the lead never moved to Grok Build; it sat paused until the person's usage came back.",
  start: {
    start: "2026-12-04T17:00:00Z",
    routes: { lead: ["claude/subscription/opus@high", "grok/cursor/grok-build"] },
    catalog: { models: { "grok/cursor/grok-build": { enabled: true } } },
  },
  async run(sim) {
    const lead = sim.lead();
    lead.sessions.start();
    await lead.run("10s");
    assert.deepEqual(lead.tab.sent, [FIRST_MESSAGE]);
    assert.equal(lead.sessions.current?.harness, "claude");

    lead.claudeWrites(said("user", "How's the catalog work going?"));
    lead.claudeWrites(said("assistant", "Two PRs are in review; the third is waiting on CI."));
    sim.advance("3m");

    // The grace note alone isn't the agent down: the turn may still finish.
    lead.claudeWrites(grace);
    lead.claudeWrites(said("assistant", "I've reached the limit, so I'm stopping here."));
    await lead.run("10s");
    assert.equal(lead.sessions.current?.harness, "claude", "the grace note doesn't move the lead");

    // Claude Code pauses the session: that's the agent down, and the lead moves on.
    lead.claudeWrites(paused);
    await lead.run("10s");
    assert.equal(lead.sessions.current?.harness, "grok", "the pause moves the lead to its next configuration");
    const s = switches(sim);
    assert.equal(s.length, 1);
    assert.match(s[0]?.why ?? "", /continue automatically at 5:30pm/);
    assert.match(lead.tab.sent.at(-1) ?? "", /Two PRs are in review/, "the conversation is carried over");

    const exit = sim.db.prepare("SELECT payload FROM events WHERE kind = 'agent_exit' ORDER BY seq DESC LIMIT 1").get() as {
      payload: string;
    };
    const p = JSON.parse(exit.payload) as { account?: string; lead?: boolean };
    assert.equal(p.account, "claude/subscription", "the stop names its connection, so workers hold too");
    assert.equal(p.lead, true);
  },
} satisfies Incident;
