import assert from "node:assert/strict";
import { FIRST_MESSAGE } from "../../src/lead/sessions.ts";
import type { Incident } from "../sim.ts";

const firsts = (sim: Parameters<Incident["run"]>[0]) =>
  (
    sim.db.prepare("SELECT actor, payload FROM events WHERE kind = 'lead_message' ORDER BY seq").all() as {
      actor: string;
      payload: string;
    }[]
  )
    .map((r) => ({ actor: r.actor, ...(JSON.parse(r.payload) as { outcome: string; via: string; text: string; how?: string }) }))
    .filter((d) => d.via === "first");

// A new lead session got no prompt (its task is empty on a normal start, and a resumed Claude Code session dropped
// it), so the model couldn't take a turn until something landed in its input box: it sat waiting with work queued.
// Every start now sends a short first message: typed into its tab when it runs in one, else as the harness's opening
// prompt, a resumed conversation too.
export default {
  id: "lead-first-message",
  incident:
    "2026-12-04: a new lead session sat idle until the person typed: it was started with no first message, and a resumed one dropped its prompt",
  start: { start: "2026-12-04T21:00:00Z", routes: { lead: ["claude/subscription/opus@high"] } },
  async run(sim) {
    const lead = sim.lead();
    lead.tab.history.push("Claude Code is starting…");
    lead.tab.status = "unknown"; // Herdr hasn't told its agent yet: its own session's first message still goes
    lead.sessions.start();
    assert.equal(lead.child.argv.includes(FIRST_MESSAGE), false, "in a tab, it's typed, not passed");
    await lead.run("10s");
    assert.deepEqual(lead.tab.sent, [FIRST_MESSAGE]);
    assert.deepEqual(
      firsts(sim).map((d) => [d.actor, d.outcome]),
      [["radar", "delivered"]],
    );
    const id = lead.sessions.current?.id as string;
    lead.claudeWrites({ type: "user", message: { role: "user", content: FIRST_MESSAGE } });
    lead.child.exit(0);
    assert.equal(await lead.step(), 0, "the person left");

    // Outside Herdr (no tab to type into): the harness takes it as its opening prompt, a resumed conversation too.
    const plain = sim.lead({ herdr: false });
    plain.sessions.start();
    assert.equal(plain.child.argv.at(-1), FIRST_MESSAGE);
    plain.child.exit(0);
    await plain.step();
    const resumed = sim.lead({ herdr: false });
    resumed.sessions.start({ id, resume: true });
    assert.equal(resumed.child.flag("--resume"), id);
    assert.equal(resumed.child.argv.at(-1), FIRST_MESSAGE, "a resumed conversation gets it too");
    assert.deepEqual(
      firsts(sim).map((d) => d.how ?? "typed"),
      ["typed", "the harness's opening prompt", "the harness's opening prompt"],
    );
  },
} satisfies Incident;
