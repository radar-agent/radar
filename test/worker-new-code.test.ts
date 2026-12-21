// A worker started before Radar's code changed on disk settles its hand-back on the new code: in a fresh process, as
// the hub settles a worker machine's (`radar node finish-run`), so the gate, the push and the PR never run on code
// whose database has moved on under it.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { LocalWorkerApi } from "../src/conductor/worker-api.ts";
import { NO_USAGE } from "../src/harness/harness.ts";
import type { Logger } from "../src/lib/log.ts";
import { Sim } from "./sim.ts";

let sim: Sim | null = null;
afterEach(() => {
  sim?.close();
  sim = null;
});

function recording(): { log: Logger; said: string[] } {
  const said: string[] = [];
  const log: Logger = {
    debug: () => {},
    info: (e) => said.push(e),
    warn: (e) => said.push(e),
    error: (e) => said.push(e),
    with: () => log,
  };
  return { log, said };
}

const end = {
  code: 1,
  why: "the agent crashed",
  harnessError: "",
  stopped: null,
  lastWords: "",
  steps: [],
  usage: NO_USAGE,
  model: null,
  ms: 600_000,
  cwd: null,
};

test("a run's end after the code changed is settled in a fresh process on the new code", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  const t = s.ticket("Cart: total an empty cart as zero");
  assert.deepEqual(await s.tick(), [t.id]);
  const { log, said } = recording();
  const epoch = s.get(t.id).claim_epoch;
  const api = new LocalWorkerApi({ ...s.wc, log }, t.id, epoch, { stamp: "0.0.0@0" });
  const { quick } = await api.ended(end);
  await api.finish({ ...end, quick });
  assert.ok(said.includes("worker.finish_on_new_code"), said.join(", "));
  assert.ok(!said.includes("worker.finish_on_new_code_failed"), "the fresh process settled it");
  assert.ok(s.queued(t.id), "back for another try, as the code on disk decided");
  assert.equal(s.get(t.id).claim_epoch, epoch);
});

test("the same code settles the run here", async () => {
  const s = (sim = new Sim({ start: "2026-12-18T09:00:00Z", maxWorkers: 1 }));
  const t = s.ticket("Cart: show the empty state");
  assert.deepEqual(await s.tick(), [t.id]);
  const { log, said } = recording();
  const api = new LocalWorkerApi({ ...s.wc, log }, t.id, s.get(t.id).claim_epoch);
  const { quick } = await api.ended(end);
  await api.finish({ ...end, quick });
  assert.ok(!said.includes("worker.finish_on_new_code"));
  assert.ok(s.queued(t.id), "its run wants the next worker");
});
