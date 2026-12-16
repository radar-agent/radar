import assert from "node:assert/strict";
import { moduleArrived } from "../../src/data/queries/invariants.ts";
import * as workers from "../../src/data/tables/workers.ts";
import type { Incident } from "../sim.ts";

export default {
  id: "route-logged-before-fit",
  incident:
    "2026-12-16: after an update brought in the fit module, `radar eval invariants` reported route-logged broken three times: " +
    "runs the previous build had started minutes before the update, when nothing recorded routing decisions yet.",
  start: { start: "2026-12-16T19:10:00Z", routes: { "*": ["claude/subscription/opus@medium"] } },
  async run(sim) {
    const arrived = moduleArrived(sim.db, "fit");
    assert.ok(arrived, "the fit module's migrations record when it came in");
    // Runs the previous build started: a build, an experiment's challenger and a PR round, none with a decision logged.
    const before = [
      ["Orders keep their owner", 27, "claude/subscription/opus@medium"],
      ["A work order keeps its owner", 23, "grok/cursor/composer-2.5@high"],
      ["Round on a PR", 3, "claude/subscription/sonnet@medium"],
    ] as const;
    for (const [title, minutes, route] of before) {
      const t = sim.ticket(title, { status: "backlog" });
      workers.insert(sim.db, { ticket: t.id, epoch: 1, cwd: sim.w.dir, started_at: arrived - minutes * 60_000, route });
    }
    // A run this build starts logs its decision.
    const now = sim.ticket("Moves keep their owner");
    assert.deepEqual(await sim.tick(), [now.id]);
    sim.advance("20m");
    sim.end(now.id, { done: true });
    assert.deepEqual(
      sim.violations().filter((v) => v.invariant === "route-logged"),
      [],
      "runs from before the module came in can't break its invariant",
    );
  },
} satisfies Incident;
