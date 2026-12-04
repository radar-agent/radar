import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { worktrees } from "../src/pool/git.ts";
import { addRepo, health, lease, PoolFull, releaseSlot, shrink, slotsOf } from "../src/pool/pool.ts";
import { claim, createTicket, getTicket } from "../src/tasks/tickets.ts";
import { g, type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => (w = world()));
afterEach(() => w.cleanup());

const ticketFor = (repo = "clone") => {
  const t = createTicket(w.db, "t", { title: "work", repo });
  claim(w.db, "t", t.id, "w", 60_000);
  return t.id;
};
const slotDirs = () =>
  existsSync(join(w.home.pool, "clone")) ? readdirSync(join(w.home.pool, "clone")).filter((n) => n.startsWith("slot-")) : [];

describe("pool", () => {
  test("never creates more slots than the pool size; extra work waits", () => {
    addRepo(w.pc, { path: w.clone, pool_size: 2 });
    lease(w.pc, ticketFor());
    lease(w.pc, ticketFor());
    assert.throws(() => lease(w.pc, ticketFor()), PoolFull);
    assert.equal(slotDirs().length, 2);
    assert.equal(worktrees(w.clone).length, 3, "main checkout + 2 slots");
  });

  test("a released slot is reused, not copied", () => {
    addRepo(w.pc, { path: w.clone, pool_size: 3 });
    for (let i = 0; i < 10; i++) {
      const id = ticketFor();
      lease(w.pc, id);
      releaseSlot(w.pc, id);
    }
    assert.deepEqual(slotDirs(), ["slot-1"]);
  });

  test("a failing install hands the slot back; retries never make new copies", () => {
    addRepo(w.pc, { path: w.clone, pool_size: 3, install: ["node", "-e", "process.exit(3)"] });
    const id = ticketFor();
    for (let i = 0; i < 5; i++) assert.throws(() => lease(w.pc, id), /install failed/);
    assert.deepEqual(slotDirs(), ["slot-1"]);
    assert.equal(slotsOf(w.db, "clone")[0]?.state, "free");
    const branches = g(w.clone, "branch", "--format=%(refname:short)").split("\n");
    assert.deepEqual(
      branches.filter((b) => b.startsWith("radar/")),
      [getTicket(w.db, id)?.branch],
      "one branch, never renamed",
    );
  });

  test("installs run only when the lockfile changes", () => {
    const count = join(w.dir, "installs");
    process.env.RADAR_TEST_COUNT = count;
    addRepo(w.pc, {
      path: w.clone,
      pool_size: 1,
      install: ["node", "-e", "require('fs').appendFileSync(process.env.RADAR_TEST_COUNT,'x')"],
    });
    const installs = () => (existsSync(count) ? readFileSync(count, "utf8").length : 0);
    for (let i = 0; i < 3; i++) {
      const id = ticketFor();
      lease(w.pc, id);
      releaseSlot(w.pc, id);
    }
    assert.equal(installs(), 1);
    writeFileSync(join(w.upstream, "package-lock.json"), '{"v":2}\n');
    g(w.upstream, "commit", "-qam", "bump deps");
    const id = ticketFor();
    lease(w.pc, id);
    assert.equal(installs(), 2);
  });

  test("release saves uncommitted work on the branch and keeps ignored files (deps, caches)", () => {
    addRepo(w.pc, { path: w.clone, pool_size: 1 });
    const id = ticketFor();
    const slot = lease(w.pc, id);
    writeFileSync(join(slot.path, "feature.txt"), "work\n");
    mkdirSync(join(slot.path, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(slot.path, "node_modules", "dep", "index.js"), "1\n");
    const { wip } = releaseSlot(w.pc, id);
    assert.ok(wip);
    assert.equal(g(w.clone, "show", `${getTicket(w.db, id)?.branch}:feature.txt`), "work");
    assert.ok(existsSync(join(slot.path, "node_modules", "dep", "index.js")), "node_modules survives");
    assert.equal(g(slot.path, "status", "--porcelain"), "");
    // The next ticket resumes in the same slot, deps already there.
    const next = ticketFor();
    const again = lease(w.pc, next);
    assert.equal(again.path, slot.path);
    assert.ok(!existsSync(join(again.path, "feature.txt")), "the other ticket's work isn't on this branch");
  });

  test("a ticket's retry resumes its own branch", () => {
    addRepo(w.pc, { path: w.clone, pool_size: 1 });
    const id = ticketFor();
    const s = lease(w.pc, id);
    writeFileSync(join(s.path, "a.txt"), "1\n");
    releaseSlot(w.pc, id);
    const s2 = lease(w.pc, id);
    assert.ok(existsSync(join(s2.path, "a.txt")));
  });

  test("no slot is made when the disk budget is short", () => {
    addRepo(w.pc, { path: w.clone, pool_size: 2 });
    const pc = { ...w.pc, budget: { minFreeGiB: 10 ** 9, minFreeInodePct: 0 } };
    assert.throws(() => lease(pc, ticketFor()), /GiB free/);
    assert.equal(slotDirs().length, 0);
    assert.equal(slotsOf(w.db).length, 0);
  });

  test("shrink moves slots to trash and unregisters them", () => {
    addRepo(w.pc, { path: w.clone, pool_size: 2 });
    const a = ticketFor();
    const b = ticketFor();
    lease(w.pc, a);
    lease(w.pc, b);
    releaseSlot(w.pc, a);
    releaseSlot(w.pc, b);
    const trashed = shrink(w.pc, "clone", 1);
    assert.equal(trashed.length, 1);
    assert.deepEqual(slotDirs(), ["slot-1"]);
    assert.equal(readdirSync(w.home.trash).filter((n) => !n.startsWith(".")).length, 1);
    assert.equal(worktrees(w.clone).length, 2);
  });

  test("health reports worktrees Radar doesn't own without touching them", () => {
    const r = addRepo(w.pc, { path: w.clone, pool_size: 1 });
    g(w.clone, "worktree", "add", "-q", join(w.dir, "handmade"), "-b", "mine");
    const h = health(w.pc, r);
    assert.equal(h.foreign.length, 1);
    assert.ok(existsSync(join(w.dir, "handmade")));
  });
});

test("a stream's checkouts are its own: its tickets use them first, then General's; General never takes them", async () => {
  const { capacity } = await import("../src/pool/pool.ts");
  const { createTicket, claim } = await import("../src/tasks/tickets.ts");
  const { createStream, streamOf } = await import("../src/tasks/streams.ts");
  const r = addRepo(w.pc, { path: w.clone, pool_size: 3 });
  assert.throws(() => createStream(w.db, "t", 3, "ui", { checkouts: { [r.name]: 3 } }), /leave General at least one/);
  createStream(w.db, "t", 3, "ui", { checkouts: { [r.name]: 1 }, match: { titles: ["design system"] } });
  const s = (title: string, labels: string[] = []) => streamOf(w.db, { id: "x", title, labels }).stream;
  assert.equal(s("Design system architecture wave 3"), "ui", "matched by title, any case");
  assert.equal(s("Fix login", ["stream:ui"]), "ui", "or by label");
  assert.equal(s("Fix login", ["lane:ui"]), "ui", "and the old lane label still works");
  assert.equal(s("Fix login"), null);
  const start = (title: string) => {
    const t = createTicket(w.db, "t", { title, repo: r.name });
    claim(w.db, "t", t.id, `w-${t.id}`, 60_000);
    return lease(w.pc, t.id, { deps: false });
  };
  assert.deepEqual([capacity(w.db, r.name, ["ui"]), capacity(w.db, r.name, [null])], [1, 2]);
  const ui = start("Design system wave 1");
  assert.equal(ui.stream, "ui");
  assert.equal(capacity(w.db, r.name, ["ui"]), 0, "the stream's one checkout is busy");
  const ui2 = start("Design system wave 2");
  assert.equal(ui2.stream, null, "a second UI ticket takes a General checkout");
  const a = start("Fix login");
  assert.equal(a.stream, null);
  assert.equal(capacity(w.db, r.name, [null]), 0);
  assert.throws(() => start("Fix signup"), /all 2 slots are busy/, "and General's work never takes the UI checkout");
});

test("a stream's checkouts given after the checkouts were made take over a spare one", async () => {
  const { createTicket, claim } = await import("../src/tasks/tickets.ts");
  const { createStream } = await import("../src/tasks/streams.ts");
  const repo = addRepo(w.pc, { path: w.clone, pool_size: 2 });
  const start = (title: string) => {
    const t = createTicket(w.db, "t", { title, repo: repo.name });
    claim(w.db, "t", t.id, `w-${t.id}`, 60_000);
    return lease(w.pc, t.id, { deps: false });
  };
  const a = start("one");
  const b = start("two");
  releaseSlot(w.pc, a.ticket as string);
  releaseSlot(w.pc, b.ticket as string);
  createStream(w.db, "t", 3, "ui", { checkouts: { [repo.name]: 1 }, match: { titles: ["ui"] } });
  const { capacity } = await import("../src/pool/pool.ts");
  assert.equal(
    capacity(w.db, repo.name, ["ui"]),
    1,
    "the conductor counts the spare one as room, or it never starts the stream's work (2026-11-30)",
  );
  const ui = start("UI work");
  assert.equal(ui.stream, "ui", "two general checkouts, one allowed: one becomes the stream's");
  assert.equal(slotsOf(w.db, repo.name).length, 2, "no third made");
  assert.equal(capacity(w.db, repo.name, ["ui"]), 0, "now it's busy");
  assert.equal(capacity(w.db, repo.name, [null]), 1);
});
