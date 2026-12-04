import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { openTicketPr } from "../../src/github/prs.ts";
import { landTicket } from "../../src/pool/land.ts";
import { updateRepo } from "../../src/pool/pool.ts";
import { getRepo } from "../../src/pool/repos.ts";
import { createTicket, patchTicket, relate } from "../../src/tasks/tickets.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

export default {
  id: "local-trunk-pr",
  incident:
    "2026-11-28: told to keep Design system work on the local trunk, a ticket still pushed and opened #112 (a ui spec fix cut from master).",
  start: { start: "2026-11-28T20:00:00Z" },
  async run(sim) {
    const trunk = "radar/web-app--trunk";
    const clone = sim.w.clone;
    g(clone, "branch", trunk, "main");
    updateRepo(sim.w.pc, "clone", { push_remote: "origin", push_on: "review" });
    // The lead's instruction, said where Radar reads it: an epic that lands locally, its tickets on the trunk.
    const epic = createTicket(sim.db, "agent:lead", {
      title: "Design system on the trunk",
      type: "epic",
      land: "local",
      status: "backlog",
    });
    const t = sim.ticket("ui specs: turn off Node's web storage"); // no "Design system" in the title: no lane catches it
    relate(sim.db, "agent:lead", epic.id, t.id, "parent_of");
    patchTicket(sim.db, "agent:lead", t.id, { base: trunk });

    assert.deepEqual(await sim.tick(), [t.id]);
    const slot = (sim.db.prepare("SELECT path FROM slots WHERE ticket = ?").get(t.id) as { path: string }).path;
    writeFileSync(join(slot, "vitest.setup.ts"), "// --no-webstorage\n");
    g(slot, "add", "-A");
    g(slot, "commit", "-qm", "fix(ui): turn off Node's web storage in the ui specs");
    const remote = g(clone, "ls-remote", "origin");
    sim.end(t.id, { done: true });
    assert.equal(sim.count("pushed"), 0, "hand-back pushed nothing");
    assert.equal(g(clone, "ls-remote", "origin"), remote);
    assert.throws(
      () =>
        openTicketPr({ ...sim.prc, cfg: sim.c.cfg, checkout: (_id, fn) => fn(slot) }, "agent:worker", {
          ticket: sim.get(t.id),
          repo: getRepo(sim.db, "clone"),
          cwd: slot,
          draft: false,
        }),
      /lands locally \(epic/,
    );
    assert.equal(sim.gh.created.length, 0, "no PR");

    const r = landTicket(sim.db, "agent:lead", t.id);
    assert.equal(r.onto, trunk);
    assert.equal(g(clone, "log", "-1", "--format=%s", trunk), "fix(ui): turn off Node's web storage in the ui specs");
    assert.equal(g(clone, "ls-remote", "origin"), remote, "landing pushed nothing either");
  },
} satisfies Incident;
