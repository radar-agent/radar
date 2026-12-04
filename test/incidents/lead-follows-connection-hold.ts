import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

// Times, tickets and words invented. The lead's own session can say nothing Radar recognises when a limit stops it
// (a harness whose wording changed, one with no readable session log, a pause instead of an exit). The workers on the
// same connection do say so, and the conductor holds the connection: the lead moves too, at its next quiet moment.
const LIMIT = "You've hit your 5-hour limit · resets 9pm (UTC)";

export default {
  id: "lead-follows-connection-hold",
  incident:
    "2026-12-04: a usage limit held every worker on claude/subscription, but Radar's own session on it never moved to its fallback, because nothing in its own transcript read as a limit.",
  start: {
    start: "2026-12-04T19:00:00Z",
    routes: { "*": ["claude/subscription/opus"], lead: ["claude/subscription/opus@high", "grok/cursor/grok-build"] },
    catalog: { models: { "grok/cursor/grok-build": { enabled: true } } },
  },
  async run(sim) {
    const lead = sim.lead();
    lead.sessions.start();
    await lead.run("10s");
    assert.equal(lead.sessions.current?.harness, "claude");

    sim.ticket("Tidy the settings page");
    sim.ticket("Fix the flaky upload test");
    const started = await sim.nextStart();
    assert.equal(started.length, 2);

    // The person is typing to the lead when the workers hit the limit: nothing moves under their draft.
    lead.tab.personTypes("can you check on the up");
    for (const id of started) sim.end(id, { exit: 1, why: LIMIT });
    await sim.tick();
    await lead.run("2m", "10s");
    assert.equal(lead.sessions.current?.harness, "claude", "never switched out from under the person's draft");

    // The box clears (the person sent it, or deleted it) and the tab goes quiet: the lead moves.
    lead.tab.personTypes("");
    await lead.run("2m", "10s");
    assert.equal(lead.sessions.current?.harness, "grok", "the held connection moves the lead to its next configuration");
    const sw = sim.db.prepare("SELECT payload FROM events WHERE kind = 'lead_switched'").all() as { payload: string }[];
    assert.equal(sw.length, 1);
    assert.match(sw[0]?.payload ?? "", /5-hour limit/, "with the limit's own words as the reason");
  },
} satisfies Incident;
