import assert from "node:assert/strict";
import { type LeadItem, leadEvents } from "../../src/lead/wake.ts";
import { createTicket, setStatus } from "../../src/tasks/tickets.ts";
import type { Incident, Sim } from "../sim.ts";

const MIN = 60_000;
const PERSON = "human:sim";

// A gate parked in backlog blocks one todo ticket. It also blocked a ticket that was later cancelled, whose own
// dependents wait on something else: the gate holds up one ticket, not all of them.
export default {
  id: "chain-through-closed",
  incident:
    "2026-12-05: the lead heard that 6 todo tickets were blocked by a backlog gate; only one was, the rest hung off a ticket the gate once blocked that had since been cancelled",
  start: { start: "2026-12-05T09:00:00Z", poolSize: 4, maxWorkers: 3 },
  async run(sim) {
    const gate = createTicket(sim.db, PERSON, { title: "Gate: wait for the schema decision", repo: "clone", status: "backlog" }).id;
    createTicket(sim.db, PERSON, { title: "Apply the schema", repo: "clone", blockedBy: [gate] });
    const old = createTicket(sim.db, PERSON, { title: "Old plan: rewrite the importer", repo: "clone", blockedBy: [gate] }).id;
    // Its dependents also wait on another ticket in backlog.
    const other = createTicket(sim.db, PERSON, { title: "Importer: decide the format", repo: "clone", status: "backlog" }).id;
    for (let i = 1; i <= 5; i++) createTicket(sim.db, PERSON, { title: `Importer step ${i}`, repo: "clone", blockedBy: [old, other] });
    setStatus(sim.db, PERSON, old, "cancelled", { reason: "replaced" });

    let cursor = 0;
    const heard: LeadItem[] = [];
    for (let i = 0; i < 15; i++) {
      await sim.tick();
      const { items, last } = leadEvents(sim.db, cursor);
      cursor = last;
      heard.push(...items);
      sim.advance(MIN);
    }
    const gateNews = heard.filter((i) => i.text.includes(`blocked by ${gate}`));
    assert.equal(gateNews.length, 1, "the gate's dead chain is news");
    assert.match(
      gateNews[0]?.text ?? "",
      /^1 todo ticket is blocked by/,
      "one ticket: the one it blocks, not those behind a cancelled one",
    );
  },
} satisfies Incident & { run(sim: Sim): Promise<void> };
