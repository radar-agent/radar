// The command line as the lead uses it: filters that do what they say, and a flag a command ignores said out loud.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAsk } from "../src/inbox/asks.ts";
import { createTicket, getTicket } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const radar = (...args: string[]) => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, "../src/cli/main.ts"), ...args], {
    env: { ...process.env, RADAR_HOME: w.home.root },
    encoding: "utf8",
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
};

test("radar list filters by an epic's children and a branch pattern", () => {
  const epic = createTicket(w.db, "human:me", { title: "Catalog", type: "epic" });
  const a = createTicket(w.db, "human:me", { title: "Search slice", parent: epic.id });
  const b = createTicket(w.db, "human:me", { title: "Unrelated" });
  w.db.prepare("UPDATE tickets SET branch = ? WHERE id = ?").run(`radar/${b.id}`, b.id);

  const kids = radar("list", "--parent", epic.id);
  assert.match(kids.out, new RegExp(a.id));
  assert.doesNotMatch(kids.out, new RegExp(b.id));
  const branched = radar("list", "--branch", "radar/rd-*");
  assert.match(branched.out, new RegExp(b.id));
  assert.doesNotMatch(branched.out, new RegExp(a.id));
  assert.equal(branched.err, "", "nothing ignored");
});

test("a flag a command doesn't read is reported as ignored, on stderr, after it ran", () => {
  createTicket(w.db, "human:me", { title: "Anything" });
  const r = radar("list", "--colour", "red");
  assert.equal(r.code, 0);
  assert.match(r.err, /radar list ignored --colour: it doesn't take that here/);
});

test("radar show takes any id: an ask's, a source's, a decision's, as radar get shows them", () => {
  const ask = createAsk(w.db, "agent:lead", { question: "Ship the beta on Friday?", options: [{ choice: "yes" }, { choice: "no" }] });
  const r = radar("show", ask.id);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Ship the beta on Friday\?/);
  assert.match(radar("show", "rd-zzzzzz").err, /no ticket rd-zzzzzz/, "a ticket's id is still a ticket's");
});

test("radar patch ticket takes --accept as radar new does; a refused patch changes nothing and says so", () => {
  const t = createTicket(w.db, "human:me", { title: "Tidy", brief: "old brief" });
  const ok = radar("patch", "ticket", t.id, "--accept", "lint passes", "--accept", "no new deps");
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual(
    getTicket(w.db, t.id)?.acceptance.map((x) => x.text),
    ["lint passes", "no new deps"],
  );
  const bad = radar("patch", "ticket", t.id, "--brief", "new brief", "--status", "in_progress");
  assert.notEqual(bad.code, 0);
  assert.match(bad.err, /nothing was changed/);
  assert.equal(getTicket(w.db, t.id)?.brief, "old brief", "the brief given with it isn't applied either");
});

test("radar status <id> cancelled --why keeps the reason; the worker's handoff is left alone", () => {
  const t = createTicket(w.db, "human:me", { title: "Old branch" });
  w.db.prepare("UPDATE tickets SET handoff = 'what the worker said' WHERE id = ?").run(t.id);
  const r = radar("status", t.id, "cancelled", "--why", "refiled on a clean branch");
  assert.equal(r.code, 0, r.err);
  assert.equal(getTicket(w.db, t.id)?.close_reason, "refiled on a clean branch");
  assert.equal(getTicket(w.db, t.id)?.handoff, "what the worker said");
});

test("radar ask --ticket from outside the ticket's run says the ticket carries on", () => {
  const t = createTicket(w.db, "human:me", { title: "Running" });
  const r = radar("ask", "Should this wait?", "--ticket", t.id);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /linked to rd-[a-z0-9]{6}, which carries on as it is/);
});
