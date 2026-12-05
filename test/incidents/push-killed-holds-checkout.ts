import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { health } from "../../src/pool/pool.ts";
import { getRepo } from "../../src/pool/repos.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const ROOT = join(import.meta.dirname, "..", "..");

/** A trunk push in its own process, borrowing a checkout for the repo's pre-push hook (src/pool/trunk.ts), killed while
 *  the hook runs: the conductor restarting mid-push. Resolves once the process is gone. */
async function pushKilledMidway(home: string, commit: string, dir: string): Promise<void> {
  const script = join(dir, "push.mjs");
  writeFileSync(
    script,
    `import { openDb } from ${JSON.stringify(join(ROOT, "src/data/db.ts"))};
import { homeAt } from ${JSON.stringify(join(ROOT, "src/lib/home.ts"))};
import { consoleLogger } from ${JSON.stringify(join(ROOT, "src/lib/log.ts"))};
import { withCommitCheckout } from ${JSON.stringify(join(ROOT, "src/pool/pool.ts"))};
const home = homeAt(process.argv[2]);
const pc = { db: openDb(home.db), home, log: consoleLogger("push", "off"), actor: "conductor", budget: { minFreeGiB: 0, minFreeInodePct: 0, dockerMaxGB: 0 } };
withCommitCheckout(pc, "clone", process.argv[3], () => {
  console.log("pre-push hook running");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
`,
  );
  const child = spawn(process.execPath, [script, home, commit], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((ok, fail) => {
    child.stdout.on("data", (b: Buffer) => b.toString().includes("pre-push hook running") && ok());
    child.on("exit", (code) => fail(new Error(`the push exited (${code}) before its hook ran`)));
  });
  const gone = new Promise((ok) => child.on("exit", ok));
  child.kill("SIGKILL");
  await gone;
}

export default {
  id: "push-killed-holds-checkout",
  incident:
    "2026-12-04: three of a repo's four checkouts stayed leased with no ticket and nothing running in them, each from a trunk push whose pre-push hook was still running when the conductor restarted; the borrow's `finally` never ran, so nothing gave them back and the repo ran one ticket at a time.",
  start: { start: "2026-12-04T16:00:00Z", poolSize: 1 },
  async run(sim) {
    // The repo's one checkout, made by a first ticket and free again.
    const first = sim.ticket("Carve the API client").id;
    assert.deepEqual(await sim.tick(), [first]);
    sim.end(first, { done: true });

    // A trunk push borrows it for the pre-push hook, and the restart kills it mid-hook.
    await pushKilledMidway(sim.w.home.root, g(sim.w.clone, "rev-parse", "HEAD"), sim.w.dir);
    const held = sim.db.prepare("SELECT state, ticket FROM slots").get() as { state: string; ticket: string | null };
    assert.deepEqual({ ...held }, { state: "leased", ticket: null }, "the checkout is left leased, with no ticket");
    assert.deepEqual(health(sim.w.pc, getRepo(sim.db, "clone")).abandoned, [1], "radar doctor names it");

    // The next tick gives it back, and the waiting ticket starts in it.
    sim.advance("10s");
    const next = sim.ticket("Wire the client into checkout").id;
    assert.deepEqual(await sim.tick(), [next], "the checkout is back in the pool");
    assert.equal(sim.count("slot_reclaimed"), 1, "given back once, and said so");
  },
} satisfies Incident;
