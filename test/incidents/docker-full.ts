import assert from "node:assert/strict";
import { dockerBudget, dockerCheck } from "../../src/pool/docker.ts";
import { fakeDockerDisk } from "../helpers.ts";
import type { Incident } from "../sim.ts";

// The disk Docker Desktop had (DiskSizeMiB 101420), and what it held at 15:19: 21 GB of images, 76 GB of build cache.
const DISK = 97;

export default {
  id: "docker-full",
  incident:
    "2026-12-01 14:52-15:19: the Docker budget's prunes (--filter until=24h, --max-used-space) exited 0 and freed nothing, four times; it checked only when a checkout was released, so a 35-minute acceptance-test run filled Docker's disk to 0 bytes free and its Postgres couldn't start.",
  start: { start: "2026-12-01T22:40:00Z", maxWorkers: 3 },
  async run(sim) {
    const real = { ...dockerCheck };
    try {
      sim.c.cfg.budget = { minFreeGiB: 0, minFreeInodePct: 0, dockerMaxGB: 80, dockerTargetGB: 60, dockerMinFreeGB: 10 };
      const pc = { db: sim.db, home: sim.w.home, log: sim.c.log, actor: "cli" as const, budget: sim.c.cfg.budget };
      // Docker at the start of the test run: 70 GB used. The check runs in place of the detached child.
      let pruned = fakeDockerDisk([{ images: 21, cache: 49 }]);
      let used = 70;
      dockerCheck.free = () => (DISK - used) * 1e9;
      dockerCheck.start = () => void dockerBudget(pc);
      dockerCheck.room = null;

      const e2e = sim.ticket("Acceptance tests: wave 2").id;
      assert.deepEqual(await sim.tick(), [e2e], "27 GB free: it starts");
      assert.deepEqual(pruned(), [], "within the budget: nothing pruned");

      // Its image builds fill Docker while it runs; its checkout is held the whole time.
      sim.advance("5m");
      used = DISK;
      pruned = fakeDockerDisk([
        { images: 21, cache: 76 },
        { images: 21, cache: 76 },
        { images: 21, cache: 57 },
      ]);
      const next = sim.ticket("Next catalog ticket").id;
      assert.deepEqual(await sim.tick(), [], "0 bytes free: nothing new starts in a checkout here");
      assert.equal(sim.get(next).attempts, 0, "waiting on Docker costs no attempt");

      // The check runs while the run goes on, not only once it releases its checkout, and its prunes are the plain ones.
      sim.advance("5m");
      dockerCheck.free = () => (DISK - (pruned().includes("builder prune -f") ? 78 : used)) * 1e9;
      const started = await sim.tick();
      assert.equal(sim.get(e2e).status, "in_progress", "the test run is still going");
      assert.deepEqual(pruned(), ["image prune -f", "builder prune -f"]);
      const [e] = sim.db
        .prepare("SELECT payload FROM events WHERE kind = 'docker_pruned' ORDER BY seq DESC")
        .all()
        .map((r) => JSON.parse(String((r as { payload: string }).payload)));
      assert.equal(e.freed, 19e9, "the prune freed what was reclaimable");
      assert.deepEqual(started, [next], "19 GB free again: the waiting ticket starts");
    } finally {
      Object.assign(dockerCheck, real, { room: null });
    }
  },
} satisfies Incident;
