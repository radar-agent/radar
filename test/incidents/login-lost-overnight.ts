import assert from "node:assert/strict";
import { limitChecks } from "../../src/conductor/limit-check.ts";
import { answerAsk, listAsks } from "../../src/inbox/asks.ts";
import type { Incident } from "../sim.ts";

const OUT = "Not logged in · Please run /login";

// A lost login is the person's to fix: they're asked once, and nothing keeps starting the logged-out agent meanwhile
// (each start reads its login, which can raise a prompt on their screen).
export default {
  id: "login-lost-overnight",
  incident:
    "2026-12-11 02:42 local: Claude Code lost its login while the person slept (a keychain prompt nobody answered). For five hours Radar started it about forty times: a worker let through every ten to twenty minutes, and a check from Radar's own session every few minutes, each raising the prompt again. The person heard only through Radar's session.",
  start: {
    start: "2026-12-11T10:42:00Z",
    maxWorkers: 2,
    routes: { "*": ["claude/subscription/opus"], lead: ["claude/subscription/opus@high", "grok/cursor/grok-build"] },
    catalog: { models: { "grok/cursor/grok-build": { enabled: true } } },
  },
  async run(sim) {
    const checks: number[] = [];
    const real = limitChecks.run;
    limitChecks.run = async () => {
      checks.push(sim.now());
      return { ok: false, why: OUT };
    };
    try {
      const work = ["Tidy the settings page", "Fix the flaky upload test"].map((t) => sim.ticket(t).id);
      const first = await sim.nextStart();
      assert.equal(first.length, 2);
      for (const id of first) sim.end(id, { exit: 1, why: OUT });
      await sim.tick();

      // The lead starts while the connection is held: on its next configuration.
      const lead = sim.lead();
      lead.sessions.start();
      await lead.run("10s");
      assert.equal(lead.sessions.current?.harness, "grok");

      // Five hours with nobody there: every worker let through dies the same way.
      let tries = 0;
      for (let i = 0; i < 300; i++) {
        for (const id of await sim.tick()) {
          tries++;
          sim.end(id, { exit: 1, why: OUT });
        }
        await lead.step();
        sim.advance("1m");
      }
      assert.deepEqual(checks, [], "Radar's session never starts a logged-out agent to see whether it's back");
      assert.ok(tries <= 6, `workers let through to try again back off, as for a spend cap (${tries} in five hours)`);

      // The person was asked once, in their inbox, and their answer starts work again at once.
      const asks = listAsks(sim.db, { status: "open", for: "person" }).filter((a) => /logged in/.test(a.question));
      assert.equal(asks.length, 1, "one ask for the lost login, however long it lasts");
      answerAsk(sim.db, "human:sim via ui", asks[0]?.id as string, { choice: 0 });
      const after = await sim.nextStart("2m");
      assert.equal(after.length, 1, "the answer lifts the hold: one goes first");
      for (const id of work) assert.equal(sim.get(id).attempts, 0, `${id}: a lost login costs no attempt`);
      assert.deepEqual(sim.violations(), []);
    } finally {
      limitChecks.run = real;
    }
  },
} satisfies Incident;
