import assert from "node:assert/strict";
import { consoleLogger } from "../../src/lib/log.ts";
import { perform } from "../../src/resources/registry.ts";
import { createTicket, setStatus } from "../../src/tasks/tickets.ts";
import type { Incident, Sim } from "../sim.ts";

const LEAD = "agent:lead";

// An epic is a container: its children are the work. The lead filed one with no status (todo, the default for work),
// and a worker claimed it as if it were a task.
export default {
  id: "epic-claimed",
  incident:
    "2026-12-05: the lead filed an epic for a wave of work without --backlog; it sat in todo with no blockers, and the conductor started a worker on the epic itself",
  start: { start: "2026-12-05T09:00:00Z", poolSize: 4, maxWorkers: 3 },
  async run(sim) {
    const ctx = (actor: string) => ({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: consoleLogger("t", "off"), actor });
    const epic = createTicket(sim.db, LEAD, { title: "Wave 3: reports", type: "epic", repo: "clone" }).id;
    const kids = ["Reports: list page", "Reports: export"].map(
      (title) => createTicket(sim.db, LEAD, { title, repo: "clone", parent: epic }).id,
    );
    const started = await sim.run("3m");
    assert.deepEqual(started.sort(), [...kids].sort(), "its children start; the epic never does");
    assert.equal(sim.get(epic).status, "backlog", "an epic filed with no status lives in backlog");

    // Moving an epic to todo is refused, by any path, with what to queue instead.
    assert.throws(() => setStatus(sim.db, LEAD, epic, "todo"), /epic.*container.*queue its children/);
    assert.throws(() => perform(ctx("human:sim"), "ticket", "patch", { id: epic, input: { status: "todo" } }), /queue its children/);
    // So is making a queued ticket an epic.
    const task = createTicket(sim.db, LEAD, { title: "Reports: charts", repo: "clone", blockedBy: [kids[0] as string] }).id;
    assert.throws(() => perform(ctx(LEAD), "ticket", "patch", { id: task, input: { type: "epic" } }), /epic.*backlog/);
  },
} satisfies Incident & { run(sim: Sim): Promise<void> };
