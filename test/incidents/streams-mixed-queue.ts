import assert from "node:assert/strict";
import { createStream } from "../../src/tasks/streams.ts";
import type { Incident } from "../sim.ts";

// The situation workstreams were built for (docs/plans/insights.md): one pool shared by the catalog trunk, the Design system
// stack and a queue of older Loans tickets, which took every worker and checkout first.
export default {
  id: "streams-mixed-queue",
  incident:
    "2026-12-01: three checkouts shared by the catalog trunk, the Design system stack and a week of Loans tickets; the older tickets held every worker and checkout while the catalog waited.",
  start: { start: "2026-12-01T17:00:00Z", poolSize: 4, maxWorkers: 3 },
  async run(sim) {
    createStream(sim.db, "human:sim", 3, "catalog", { match: { titles: ["^Catalog"] }, reserve: 1, checkouts: { clone: 1 } });
    createStream(sim.db, "human:sim", 3, "ui", { match: { titles: ["^Design system"] }, reserve: 1, checkouts: { clone: 1 } });
    const general = ["Loans: renewals", "Loans: due dates", "Shelf: holds queue"].map((t) => sim.ticket(t).id);
    const catalog = sim.ticket("Catalog wave 2: step 4").id;
    const ui = sim.ticket("Design system: header").id;

    const started = await sim.tick();
    assert.deepEqual(started, [general[0], catalog, ui], "General's one worker takes the oldest; each stream starts on its own");
    const slot = (id: string) => sim.db.prepare("SELECT stream FROM slots WHERE ticket = ?").get(id) as { stream: string | null };
    assert.deepEqual(
      [slot(general[0] as string).stream, slot(catalog).stream, slot(ui).stream],
      [null, "catalog", "ui"],
      "each on its own checkout",
    );

    sim.end(catalog, { done: true });
    const next = sim.ticket("Catalog wave 2: step 5").id;
    assert.deepEqual(await sim.tick(), [next], "the catalog's reserve is free again: its next ticket, not an older General one");
    sim.end(general[0] as string, { done: true });
    assert.deepEqual(await sim.tick(), [general[1]], "General's worker is free: its next ticket");
  },
} satisfies Incident;
