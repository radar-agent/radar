import assert from "node:assert/strict";
import { checkLimit, limitChecks, resetLimitChecks } from "../../src/conductor/limit-check.ts";
import type { Incident } from "../sim.ts";

const LIMIT = "You've hit your 5-hour limit · resets 8:10pm (America/Los_Angeles)";

// The limit was reset by hand at ~19:20; the hold waited for its hourly probe (19:58) and the stated reset (20:10).
export default {
  id: "limit-reset-by-hand",
  incident:
    "2026-12-01 18:58: Claude's 5-hour limit was reset by hand soon after, but the conductor held every Claude worker until its next hourly probe, assuming the limit until 8:10pm.",
  start: { start: "2026-12-02T02:58:00Z", maxWorkers: 3 },
  async run(sim) {
    let still = true;
    const checked: string[] = [];
    const real = limitChecks.run;
    limitChecks.run = async (argv) => {
      checked.push(argv.join(" "));
      return still ? { ok: false, why: LIMIT } : { ok: true, why: "OK" };
    };
    const pending: Promise<unknown>[] = [];
    sim.c.limitCheck = (account) => {
      const p = checkLimit({ db: sim.db, home: sim.w.home, log: sim.c.log, connectionEnv: {} }, account, sim.now());
      if (p) pending.push(p);
    };
    resetLimitChecks();
    try {
      const [a] = ["a", "b"].map((x) => sim.ticket(`Work ${x}`).id);
      const started = await sim.tick();
      sim.end(started[0] as string, { exit: 1, why: LIMIT, ms: 20 * 60_000 });
      for (const id of started.slice(1)) sim.end(id, { exit: 1, why: LIMIT, ms: 20 * 60_000 });
      assert.deepEqual(await sim.tick(), [], "held: the limit says so");
      await Promise.all(pending);
      assert.equal(checked.length, 1, "and it checks at once, with the smallest request");
      assert.match(checked[0] as string, /claude -p --model haiku/);

      sim.advance("2m");
      assert.deepEqual(await sim.tick(), [], "still held, and not checked again within five minutes");
      await Promise.all(pending);
      assert.equal(checked.length, 1);

      still = false; // the person resets the limit
      sim.advance("4m");
      await sim.tick();
      await Promise.all(pending);
      assert.equal(checked.length, 2, "five minutes on, it checks again: the request goes through");
      assert.equal(sim.count("limit_lifted"), 1);
      const next = await sim.tick();
      assert.ok(next.length >= 1, "workers start on it again at once, not at the hourly probe or the stated reset");
      assert.equal(sim.get(a as string).attempts, 0, "hitting the limit cost no attempt");
    } finally {
      limitChecks.run = real;
      resetLimitChecks();
    }
  },
} satisfies Incident;
