// Radar's Herdr panes (src/herdr/panes.ts): recorded when opened, closed by the sweep only once their owner ended, and
// never reached for real from a test. The conductor's side is replayed in test/incidents/pane-*.ts.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import * as herdrPanes from "../src/data/tables/herdr-panes.ts";
import { Herdr, herdrRunning } from "../src/herdr/client.ts";
import { HerdrLauncher } from "../src/herdr/launcher.ts";
import { endOrphanViewers, endViewer } from "../src/herdr/panes.ts";
import { FakeHerdr } from "./fakes.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const graces = { tabGraceMs: 60_000, failedTabGraceMs: 900_000 };

test("no test can reach the person's Herdr: its socket and CLI point nowhere", async () => {
  assert.equal(herdrRunning(), false);
  await assert.rejects(new Herdr().workspaces(), /is herdr running/);
  assert.ok(!process.env.HERDR_ENV, "not even when the suite runs inside a Herdr pane");
});

test("a worker machine's viewer pane is recorded and closed by the sweep once its run ended, not by a timer", async () => {
  const herdr = new FakeHerdr();
  const viewer = new HerdrLauncher(herdr, "radar", w.home.root, w.db);
  const owner = { kind: "node-viewer" as const, ticket: "rd-v1ew01", epoch: 2 };
  const p = await viewer.start({
    label: "rd-v1ew01",
    title: "rd-v1ew01 Port the CSV export",
    group: "workers",
    cwd: "/",
    env: {},
    command: "tail -F x",
    owner,
  });
  const now = Date.now();
  assert.deepEqual(await viewer.sweep({ now: now + 3_600_000, ...graces }), { closed: 0, gone: 0, failed: 0 }, "kept while its run goes");
  endViewer(w.db, owner.ticket, owner.epoch, now);
  assert.equal((await viewer.sweep({ now: now + 30_000, ...graces })).closed, 0, "kept through the grace");
  assert.equal((await viewer.sweep({ now: now + 61_000, ...graces })).closed, 1);
  assert.ok(!herdr.isOpen(p.paneId as string));

  // A daemon that stopped before its runs' viewers closed: the next one's start lets them close.
  const q = await viewer.start({
    label: "rd-v1ew02",
    group: "workers",
    cwd: "/",
    env: {},
    command: "tail -F y",
    owner: { ...owner, ticket: "rd-v1ew02" },
  });
  assert.equal(endOrphanViewers(w.db, now), 1);
  await viewer.sweep({ now: now + 61_000, ...graces });
  assert.ok(!herdr.isOpen(q.paneId as string));
});

test("the sweep keeps panes open while Herdr doesn't answer, and never touches one outside the configured workspace", async () => {
  const herdr = new FakeHerdr();
  const launcher = new HerdrLauncher(herdr, "radar", w.home.root, w.db);
  const owner = { kind: "node-viewer" as const, ticket: "rd-sw33p1", epoch: 1 };
  const p = await launcher.start({ label: "rd-sw33p1", group: "workers", cwd: "/", env: {}, command: "true", owner });
  endViewer(w.db, owner.ticket, owner.epoch, 0);
  const down = { ...herdr, workspaces: async () => Promise.reject(new Error("workspace.list: connect ENOENT")) };
  assert.deepEqual(await new HerdrLauncher(down as never, "radar", w.home.root, w.db).sweep({ now: 120_000, ...graces }), {
    closed: 0,
    gone: 0,
    failed: 0,
  });
  assert.equal(herdrPanes.find(w.db, { ticket: owner.ticket })?.closed_at, null, "not marked: nothing was confirmed");
  // Configured for another workspace now: the pane in "radar" isn't this launcher's to close.
  await new HerdrLauncher(herdr, "radar-2", w.home.root, w.db).sweep({ now: 120_000, ...graces });
  assert.ok(herdr.isOpen(p.paneId as string));
  assert.equal((await launcher.sweep({ now: 120_000, ...graces })).closed, 1);
});

test("the sweep forgets panes closed more than 30 days ago, and keeps newer ones and every open one", async () => {
  const herdr = new FakeHerdr();
  const launcher = new HerdrLauncher(herdr, "radar", w.home.root, w.db);
  const day = 86_400_000;
  const start = async (ticket: string) =>
    launcher.start({
      label: ticket,
      group: "workers",
      cwd: "/",
      env: {},
      command: "true",
      owner: { kind: "node-viewer", ticket, epoch: 1 },
    });
  for (const t of ["rd-01d001", "rd-n3w001", "rd-0pen01"]) await start(t);
  const id = (ticket: string) => herdrPanes.find(w.db, { ticket })?.id as number;
  herdrPanes.close(w.db, id("rd-01d001"), "closed", 0);
  herdrPanes.close(w.db, id("rd-n3w001"), "closed", 10 * day);
  await launcher.sweep({ now: 31 * day, ...graces });
  assert.equal(herdrPanes.find(w.db, { ticket: "rd-01d001" }), undefined, "closed 31 days ago: forgotten");
  assert.ok(herdrPanes.find(w.db, { ticket: "rd-n3w001" }), "closed 21 days ago: kept");
  assert.equal(herdrPanes.find(w.db, { ticket: "rd-0pen01" })?.closed_at, null, "open: kept, however old");
});
