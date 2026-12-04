import assert from "node:assert/strict";
import { limitChecks } from "../../src/conductor/limit-check.ts";
import { RETURN_WHY } from "../../src/lead/sessions.ts";
import type { Incident } from "../sim.ts";

const switches = (sim: Parameters<Incident["run"]>[0]) =>
  (sim.db.prepare("SELECT payload FROM events WHERE kind = 'lead_switched' ORDER BY seq").all() as { payload: string }[]).map(
    (r) => JSON.parse(r.payload) as { from: string; to: string; why: string },
  );

// Times and words invented. Radar's own session stops answering and nothing it writes says why: a harness that words
// its limit in a way Radar doesn't know (each has its own, and they change as it updates), or says nothing at all. What
// every harness does do goes through Radar's hook: a message reaches it, and a model that works calls a tool or ends its
// turn. A message with neither for five minutes, its tab quiet, gets its connection checked; a check that doesn't go
// through moves the lead on, and one that does leaves it be.
export default {
  id: "lead-stops-answering",
  incident:
    "2026-12-04: a usage limit stopped Radar's own session with words Radar didn't recognise, and it sat on the person's messages until they restarted it; nothing watched whether it was answering at all.",
  start: {
    start: "2026-12-04T15:00:00Z",
    routes: { lead: ["claude/subscription/opus@high", "grok/cursor/grok-build"] },
    catalog: { models: { "grok/cursor/grok-build": { enabled: true } } },
  },
  async run(sim) {
    let limited = false;
    const real = limitChecks.run;
    limitChecks.run = async () => (limited ? { ok: false, why: "request failed" } : { ok: true, why: "OK" });
    const send = async (lead: ReturnType<typeof sim.lead>, text: string) => {
      lead.tab.personTypes(text);
      await lead.tab.keys("p-lead", ["enter"]);
    };
    try {
      const lead = sim.lead();
      lead.sessions.start();
      await lead.run("10s");
      assert.equal(lead.sessions.current?.harness, "claude");
      await send(lead, "What's left on the billing work?");
      await lead.run("10m", "10s");
      assert.equal(lead.sessions.current?.harness, "claude", "a lead that answers is left alone");

      // Its model stops answering. A check that goes through says it's slow, not down: it stays.
      lead.stopsAnswering();
      await send(lead, "And the import job?");
      await lead.run("4m", "10s");
      assert.equal(lead.sessions.current?.harness, "claude", "four minutes is no stall");
      await lead.run("3m", "10s");
      assert.equal(lead.sessions.current?.harness, "claude", "the check went through: slow, not down");
      assert.equal(switches(sim).length, 0);

      // The next message meets the limit: the check doesn't go through, and the lead moves on.
      limited = true;
      await send(lead, "Are you there?");
      await lead.run("8m", "10s");
      assert.equal(lead.sessions.current?.harness, "grok", "a silent session whose check fails moves to the next configuration");
      const s = switches(sim);
      assert.equal(s.length, 1);
      assert.match(s[0]?.why ?? "", /hasn't answered for \d+ minutes.*check request on claude\/subscription didn't go through/);
      const exit = sim.db.prepare("SELECT payload FROM events WHERE kind = 'agent_exit' ORDER BY seq DESC LIMIT 1").get() as {
        payload: string;
      };
      assert.equal((JSON.parse(exit.payload) as { stalled?: boolean }).stalled, true);

      // It doesn't come straight back: going back needs a check of Claude that goes through.
      await lead.run("12m", "30s");
      assert.equal(lead.sessions.current?.harness, "grok", "no way back while the check still fails");
      limited = false;
      lead.answersAgain();
      await lead.run("6m", "30s");
      assert.equal(switches(sim).length, 2);
      assert.equal(switches(sim)[1]?.why, RETURN_WHY);
      assert.equal(lead.sessions.current?.harness, "claude");
    } finally {
      limitChecks.run = real;
    }
  },
} satisfies Incident;
