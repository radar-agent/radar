// The ingest module (src/ingest/module.ts) through the extension points it fills: what it adds while loaded, and that
// taking it out leaves Radar working, with what a service finds dropped and nothing of it in help, routes or briefing.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { after, afterEach, beforeEach, test } from "node:test";
import { resolve } from "../src/cli/command.ts";
import { commands } from "../src/cli/commands/index.ts";
import { helpText } from "../src/cli/help.ts";
import { MODULES } from "../src/cli/modules.ts";
import type { ConductorCtx } from "../src/conductor/conductor.ts";
import { CONDUCTOR_JOBS, runJobs } from "../src/conductor/jobs.ts";
import { BRIEFING } from "../src/context/briefing.ts";
import * as sources from "../src/data/tables/sources.ts";
import { JOB_TABS } from "../src/herdr/session.ts";
import { dropDir } from "../src/ingest/ingest.ts";
import { loadModules } from "../src/lib/modules.ts";
import { pipelinesFor } from "../src/pipelines/pipelines.ts";
import { findRoute } from "../src/ui/routes.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => {
  w.cleanup();
  loadModules(MODULES);
});
after(() => loadModules(MODULES));

const ctx = () => ({ db: w.db, home: w.home, cfg: w.cfg, log: w.pc.log });
const NOTES = "Weekly sync. Sam will send the revised estimate by Friday. We agreed to ship the importer first.";
const meeting = () => pipelinesFor(ctx()).meeting({ text: NOTES, name: "sync.txt", title: "Weekly sync", meta: {} });
const briefing = () => BRIEFING.list().flatMap((f) => f({ db: w.db, home: w.home, cfg: w.cfg }));
/** The conductor's jobs, with a launcher that records the tabs it's asked to open. */
async function jobsOpen(): Promise<string[]> {
  const opened: string[] = [];
  const launcher = { start: async (o: { label: string }) => void opened.push(o.label), close: async () => {} };
  await runJobs({ db: w.db, home: w.home, cfg: w.cfg, log: w.pc.log, launcher, baseEnv: {} } as unknown as ConductorCtx);
  return opened;
}

test("ingest loaded: a service's meeting is stored, the conductor opens a tab to read it, and the lead hears of it", async () => {
  assert.ok(pipelinesFor(ctx()).taken("meeting") && pipelinesFor(ctx()).taken("inbound"));
  assert.equal(meeting().duplicate, false);
  assert.equal(meeting().duplicate, true, "the same notes twice are stored once");
  assert.equal(sources.count(w.db, { kind: "meeting" }), 1);

  assert.deepEqual(await jobsOpen(), ["ingest"], "a stored, unread meeting opens the ingest tab");
  assert.deepEqual(await jobsOpen(), [], "not a second one while the first is reading");
  assert.ok(JOB_TABS.list().includes("ingest"), "its tab counts as Radar's");
  assert.match(briefing().join("\n"), /Meetings read: 1, latest "Weekly sync" .*; 1 not read yet/);

  assert.ok(resolve(commands(), ["ingest"]));
  const help = helpText(commands());
  assert.ok(help.indexOf("\nmeetings (") > help.indexOf("\nvoices"), "help keeps meetings after voices");
  const drop = findRoute("POST", "/api/ingest");
  assert.ok(drop);
  const data = Buffer.from(NOTES).toString("base64");
  const r = await drop.route.handle({
    c: w,
    actor: "human:me",
    params: [],
    query: {},
    body: async () => ({ name: "notes.txt", data }),
  } as never);
  assert.match(String((r as { message: string }).message), /Got notes.txt/);
  assert.equal(readdirSync(dropDir(w.home)).length, 1, "the dropped file waits in the drop folder");
});

test("ingest taken out: Radar runs without it; what a service finds is dropped, and nothing of it is offered", async () => {
  loadModules(MODULES.filter((m) => m.id !== "ingest"));
  assert.ok(!pipelinesFor(ctx()).taken("meeting") && !pipelinesFor(ctx()).taken("inbound"));
  assert.equal(meeting().duplicate, false);
  assert.equal(sources.count(w.db, { kind: "meeting" }), 0, "nothing stored");

  assert.ok(!CONDUCTOR_JOBS.list().some((j) => j.name === "ingest"));
  assert.deepEqual(await jobsOpen(), []);
  assert.ok(!JOB_TABS.list().includes("ingest"));
  assert.doesNotMatch(briefing().join("\n"), /Meetings read/);
  assert.equal(resolve(commands(), ["ingest"])?.command.name === "ingest", false);
  assert.doesNotMatch(helpText(commands()), /radar ingest/);
  assert.equal(findRoute("POST", "/api/ingest"), null);
  assert.equal(existsSync(dropDir(w.home)), false, "no drop folder made");
});
