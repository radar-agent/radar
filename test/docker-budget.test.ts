// Docker's disk under a budget (src/pool/docker.ts): past the max used or under the floor free, prune dangling images
// then all unused build cache, until under the target with the floor free; never tagged images, volumes or containers;
// never a prompt; one check per machine every ten minutes; under the floor, no checkout work starts here.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { leadEvents } from "../src/lead/wake.ts";
import { claimDockerCheck, dockerBudget, dockerCheck, dockerFree, dockerRoom, dockerUse, parseSize } from "../src/pool/docker.ts";
import { lease, releaseSlot } from "../src/pool/pool.ts";
import { addRepo } from "../src/pool/repos.ts";
import { claim, createTicket } from "../src/tasks/tickets.ts";
import { fakeDockerDisk, type World, world } from "./helpers.ts";

let w: World;
const real = { ...dockerCheck };
beforeEach(() => {
  w = world();
  dockerCheck.room = null;
});
afterEach(() => {
  Object.assign(dockerCheck, real, { room: null });
  w.cleanup();
});

const ctx = (max = 80, target = 60, floor = 10) => ({
  ...w.pc,
  budget: { minFreeGiB: 0, minFreeInodePct: 0, dockerMaxGB: max, dockerTargetGB: target, dockerMinFreeGB: floor },
});
const events = (kind: string) =>
  w.db
    .prepare("SELECT payload FROM events WHERE kind = ?")
    .all(kind)
    .map((r) => JSON.parse(String((r as { payload: string }).payload)));

test("Docker's sizes are SI, as docker system df prints them", () => {
  assert.equal(parseSize("19.57GB"), 19.57e9);
  assert.equal(parseSize("942.1kB"), 942_100);
  assert.equal(parseSize("0B"), 0);
  assert.equal(parseSize("2GiB"), 2 * 2 ** 30);
  assert.ok(Number.isNaN(parseSize("13.45GB (68%)")));
});

test("docker system df is read as images, containers, volumes and build cache", () => {
  fakeDockerDisk([{ images: 19.57, cache: 71.46, volumes: 0.35 }]);
  const u = dockerUse();
  assert.ok(u);
  assert.equal(Math.round(u.total / 1e9), 91);
  assert.equal(u.cache, 71.46e9);
});

test("free space is df's Available in a throwaway container; unknown with no image to run it in", () => {
  fakeDockerDisk([{ images: 20, cache: 20 }], { free: [16.5] });
  assert.equal(Math.round((dockerFree() ?? 0) / 1e8), 165);
  fakeDockerDisk([{ images: 20, cache: 20 }]);
  assert.equal(dockerFree(), null);
});

test("no Docker (df prints nothing): nothing is checked or pruned", () => {
  const pruned = fakeDockerDisk([]);
  assert.equal(dockerBudget(ctx()), null);
  assert.deepEqual(pruned(), []);
});

test("under the max with room free: nothing is pruned", () => {
  const pruned = fakeDockerDisk([{ images: 20, cache: 50 }], { free: [30] });
  const r = dockerBudget(ctx());
  assert.deepEqual(r?.steps, []);
  assert.deepEqual(pruned(), []);
  assert.equal(events("docker_pruned").length, 0);
});

test("the budget at 0 is off, the floor's gate too", () => {
  const pruned = fakeDockerDisk([{ images: 200, cache: 200 }], { free: [0] });
  assert.equal(dockerBudget(ctx(0)), null);
  assert.equal(dockerRoom(ctx(0)), null);
  assert.deepEqual(pruned(), []);
});

test("over the max: dangling images first, and it stops once under the target", () => {
  const pruned = fakeDockerDisk(
    [
      { images: 30, cache: 60 },
      { images: 10, cache: 45 },
    ],
    { free: [7, 42] },
  );
  const r = dockerBudget(ctx());
  assert.deepEqual(r?.steps, [{ name: "dangling images", freed: 35e9 }]);
  assert.deepEqual(pruned(), ["image prune -f"]);
  const [e] = events("docker_pruned");
  assert.equal(e.freed, 35e9);
  assert.equal(Math.round(e.free_before / 1e9), 7);
});

test("then all unused build cache, shared records too (--all), with no filter or size (the ones that freed nothing on Docker 29)", () => {
  const pruned = fakeDockerDisk(
    [
      { images: 21, cache: 78 },
      { images: 21, cache: 78 },
      { images: 21, cache: 59 },
    ],
    { free: [0, 0, 19] },
  );
  const r = dockerBudget(ctx());
  assert.deepEqual(pruned(), ["image prune -f", "builder prune -af"]);
  assert.deepEqual(
    r?.steps.map((s) => [s.name, s.freed]),
    [
      ["dangling images", 0],
      ["unused build cache", 19e9],
    ],
  );
  assert.equal(r?.over, false, "80 GB used is at the max, and 19 GB free is over the floor");
});

test("under the floor free but under the max used: it prunes all the same", () => {
  const pruned = fakeDockerDisk(
    [
      { images: 20, cache: 50 },
      { images: 20, cache: 50 },
      { images: 20, cache: 30 },
    ],
    { free: [3, 3, 23] },
  );
  const r = dockerBudget(ctx());
  assert.deepEqual(pruned(), ["image prune -f", "builder prune -af"]);
  assert.equal(r?.over, false);
});

test("every prune is forced (no prompt), and none touches tagged images, volumes or containers", () => {
  const pruned = fakeDockerDisk([{ images: 70, volumes: 10, cache: 10 }], { free: [2] });
  dockerBudget(ctx());
  assert.ok(pruned().length);
  for (const p of pruned()) {
    assert.match(p, / -a?f$/);
    assert.doesNotMatch(p, /volume|container|system prune|--filter|--max-used-space|--reserved-space|--keep-storage/);
    // `--all` only on the build cache: on images it would delete tagged ones.
    if (p.startsWith("image")) assert.doesNotMatch(p, /--all|-a/);
  }
});

test("still over after every step: the lead hears once a day, with what it freed and what's free", () => {
  fakeDockerDisk([{ images: 70, volumes: 10, cache: 10 }], { free: [2] });
  const r = dockerBudget(ctx());
  assert.equal(r?.over, true);
  dockerBudget(ctx());
  const over = events("docker_over");
  assert.equal(over.length, 1);
  assert.equal(over[0].images, 70e9);
  const news = leadEvents(w.db, 0)
    .items.map((i) => i.text)
    .join("\n");
  assert.match(
    news,
    /Docker is still over its disk budget after pruning \(which freed 0\.0 GB\): 90\.0 GB used of 80\.0 GB, 2\.0 GB free of the 10\.0 GB it needs \(images 70\.0 GB/,
  );
  assert.match(news, /no work starts in a checkout on this machine/);
});

test("one check per machine every ten minutes, across processes (the database decides)", () => {
  const t = 1_000_000_000;
  assert.equal(claimDockerCheck(w.db, t), true);
  assert.equal(claimDockerCheck(w.db, t + 60_000), false);
  assert.equal(claimDockerCheck(w.db, t + 10 * 60_000), true);
});

test("under the floor, no checkout work: read once a minute, and it starts a prune", () => {
  let reads = 0;
  let free = 4e9;
  const started: string[] = [];
  dockerCheck.free = () => {
    reads++;
    return free;
  };
  dockerCheck.start = (home) => void started.push(home.root);
  const t = 2_000_000_000;
  assert.match(dockerRoom(ctx(), t) ?? "", /Docker has 4\.0 GB free, under its 10\.0 GB floor/);
  assert.deepEqual(started, [w.home.root]);
  free = 30e9;
  assert.ok(dockerRoom(ctx(), t + 30_000), "a minute's reading stands");
  assert.equal(reads, 1);
  assert.equal(dockerRoom(ctx(), t + 61_000), null);
  dockerCheck.free = () => null;
  dockerCheck.room = null;
  assert.equal(dockerRoom(ctx(), t + 200_000), null, "can't tell: it doesn't stop work");
});

test("a checkout's release claims the check (and starts it detached); with the budget off it doesn't", () => {
  addRepo(w.pc, { path: w.clone, pool_size: 1 });
  const ticket = (title: string) => {
    const t = createTicket(w.db, "t", { title, repo: "clone" });
    claim(w.db, "t", t.id, "w", 60_000);
    return t.id;
  };
  const a = ticket("x");
  lease(w.pc, a);
  releaseSlot(w.pc, a);
  assert.equal(w.db.prepare("SELECT 1 FROM cursors WHERE name = 'docker_budget_checked'").get(), undefined);
  const started: string[] = [];
  dockerCheck.start = (home) => void started.push(home.root);
  const b = ticket("y");
  lease(ctx(), b);
  releaseSlot(ctx(), b);
  const c = ticket("z");
  lease(ctx(), c);
  releaseSlot(ctx(), c); // within ten minutes: no second check
  assert.deepEqual(started, [w.home.root]);
});
