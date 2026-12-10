// New PRs only watched is a setting that's easy to switch off by accident and easy to forget: it's said everywhere Radar
// and the person look, with who switched it off and what it leaves undone. Searching the event log finds old changes,
// and a flag a command doesn't take is refused rather than ignored.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { ReadFlags } from "../src/cli/args.ts";
import { badFlags } from "../src/cli/command.ts";
import eventsCommand from "../src/cli/commands/events.ts";
import { event } from "../src/data/db.ts";
import { DEFAULT_CONFIG } from "../src/lib/config.ts";
import { shepherdOffNote } from "../src/prs/prs.ts";
import { searchEvents } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

test("while new PRs are only watched, the note says so and who switched it off; while they're shepherded, nothing", () => {
  assert.equal(shepherdOffNote(w.db, DEFAULT_CONFIG), null);
  event(w.db, "human:me", "config_updated", null, { changes: { prShepherd: ["on", "off"] } });
  event(w.db, "human:me", "config_updated", null, { changes: { maxWorkers: [4, 6] } });
  const note = shepherdOffNote(w.db, { ...DEFAULT_CONFIG, prShepherd: "off" });
  assert.match(note?.text ?? "", /^New PRs are only watched, not shepherded \(switched off by the person, /);
  assert.equal(note?.by, "human:me", "the prShepherd change, not the newer one to another setting");
  assert.deepEqual(note?.idle, []);
});

test("searching the event log finds an old change behind many newer events", () => {
  event(w.db, "human:me", "config_updated", null, { changes: { prShepherd: ["on", "off"] } });
  for (let i = 0; i < 300; i++) event(w.db, "conductor", "status", null, { i });
  const found = searchEvents(w.db, { kind: "config_updated", actor: "human", limit: 20 });
  assert.equal(found.length, 1);
  assert.equal(searchEvents(w.db, { kind: "config_updated", actor: "agent:", limit: 20 }).length, 0);
  assert.equal(searchEvents(w.db, { since: Number.MAX_SAFE_INTEGER, limit: 20 }).length, 0);
});

test("a flag a command doesn't take is refused with what it does take, and where to look instead", () => {
  const a = (flags: Record<string, string>) => ({ pos: [], flags: new Map(Object.entries(flags).map(([k, v]) => [k, [v]])) });
  assert.equal(badFlags(eventsCommand, a({ wait: "", kinds: "x" })), null);
  assert.equal(badFlags(eventsCommand, a({ help: "" })), null);
  assert.match(badFlags(eventsCommand, a({ since: "7d" })) ?? "", /radar events doesn't take --since: it takes --wait.*radar get event/);
});

test("a flag a command never reads is reported as ignored; one it reads, or reads through all of them, isn't", () => {
  const f = new ReadFlags([
    ["status", ["todo"]],
    ["stream", ["ui"]],
  ]);
  f.get("status");
  assert.deepEqual(f.ignored(), ["stream"]);
  f.has("stream");
  assert.deepEqual(f.ignored(), []);
  const all = new ReadFlags([["title", ["x"]]]);
  assert.equal([...all.entries()].length, 1);
  assert.deepEqual(all.ignored(), [], "inputFrom-style commands take every flag as a field");
});
