// A checkout still leased to a ticket nothing runs in any more (its run stopped to ask and its agent has gone): the
// lead gives it back with `radar pool repair`, its uncommitted work saved on the ticket's branch, and it's refused,
// saying why, while an agent may still be in it. radar doctor names it the same way.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { decide } from "../src/policy/policy.ts";
import { health, KEPT_MAX_MS, repairSlot, slotOfTicket } from "../src/pool/pool.ts";
import { getRepo } from "../src/pool/repos.ts";
import { loadRole } from "../src/roles/roles.ts";
import { g } from "./helpers.ts";
import { Sim } from "./sim.ts";

let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
});

test("the lead gives back a checkout nothing runs in with radar pool repair; one an agent may be in is refused", async () => {
  sim = new Sim({ start: "2026-12-15T14:00:00Z", poolSize: 2 });
  const s = sim;
  const id = s.ticket("Map the old settings to the new ones").id;
  assert.deepEqual(await s.tick(), [id]);
  const slot = slotOfTicket(s.db, id);
  assert.ok(slot);
  writeFileSync(join(slot.path, "notes.md"), "half-written survey\n");
  s.ask(id, "Should archived settings move too?");

  // Its agent may still be writing there: the pane is open. Repair says so and leaves it.
  assert.throws(() => repairSlot(s.w.pc, "clone", slot.idx), /may still have its agent in it \(its pane is open\)/);
  assert.deepEqual(health(s.w.pc, getRepo(s.db, "clone")).orphaned, [], "nor does radar doctor count it");

  // An hour on, with no pane closed and no exit heard (a run whose pane Radar never saw go): nothing is in it.
  s.advance(KEPT_MAX_MS + 1000);
  assert.deepEqual(health(s.w.pc, getRepo(s.db, "clone")).orphaned, [slot.idx], "radar doctor names it");
  const r = repairSlot(s.w.pc, "clone", slot.idx);
  assert.equal(r.state, "free");
  assert.equal(r.released?.ticket, id);
  assert.ok(r.released?.wip, "its uncommitted work became a commit");
  assert.match(g(s.w.clone, "show", "--stat", `refs/heads/${s.get(id).branch}`), /notes\.md/, "on the ticket's branch");

  // A running ticket's checkout is refused, with the command that stops it.
  const other = s.ticket("Rename the settings page").id;
  assert.deepEqual(await s.tick(), [other]);
  const busy = slotOfTicket(s.db, other);
  assert.throws(() => repairSlot(s.w.pc, "clone", busy?.idx as number), new RegExp(`${other} is running in it`));

  // The lead may run it: it's in its shell rules' reach, as radar doctor is.
  const lead = loadRole(s.w.home, "lead");
  const allow = (command: string) => decide({ tool: "bash", name: "Bash", input: { command }, cwd: "/tmp" }, lead, s.w.home, {}).allow;
  assert.equal(allow("radar pool repair clone 1"), true);
  assert.equal(allow("radar doctor --fix"), true);
});
