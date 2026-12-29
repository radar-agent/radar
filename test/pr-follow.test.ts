// The PR follower's reads run beside the conductor's loop (src/prs/follow.ts, src/conductor/jobs.ts): a git host or a
// service that isn't answering holds up neither the queue nor each other.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { MODULES } from "../src/cli/modules.ts";
import { runConductor } from "../src/conductor/conductor.ts";
import { CONDUCTOR_JOBS, startJob } from "../src/conductor/jobs.ts";
import { lastPoll } from "../src/data/queries/prs.ts";
import * as jobRuns from "../src/data/tables/job-runs.ts";
import { ForgeError } from "../src/forge/forge.ts";
import { loadModules } from "../src/lib/modules.ts";
import { nowMs } from "../src/lib/time.ts";
import { prGoneBeforeStart } from "../src/prs/closeout.ts";
import { followApart, followPrs, PrWatcher } from "../src/prs/follow.ts";
import { getPr } from "../src/prs/prs.ts";
import { getTicket } from "../src/tasks/tickets.ts";
import { Sim } from "./sim.ts";

const START = "2026-12-10T09:00:00Z";
let sim: Sim;
beforeEach(() => {
  sim = new Sim({ start: START });
});
afterEach(() => sim.close());

test("work starts while a PR read and a module's job wait on something that never answers", async () => {
  const ended: (() => void)[] = [];
  const never = (count: () => void) => {
    count();
    return new Promise<void>((r) => ended.push(r));
  };
  let polls = 0;
  let jobs = 0;
  const stuck = () => CONDUCTOR_JOBS.add({ name: "stuck", run: () => never(() => jobs++) });
  loadModules([...MODULES, { id: "stuck", doc: "waits on a service that never answers", register: stuck }]);
  const stop = new AbortController();
  const c = {
    ...sim.c,
    cfg: { ...sim.c.cfg, tickMs: 5 },
    prWatcher: new PrWatcher(sim.prc, () => never(() => polls++)),
  };
  const loop = runConductor(c, stop.signal);
  const until = async (what: () => boolean) => {
    for (let i = 0; i < 2000 && !what(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(what());
  };
  await until(() => polls === 1 && jobs === 1);
  const { id } = sim.ticket("Urgent");
  await until(() => getTicket(sim.db, id)?.status === "in_progress");
  assert.equal(polls, 1, "one read at a time");
  assert.equal(jobs, 1, "a job still running isn't started again");
  stop.abort();
  for (const e of ended) e();
  await loop;
  loadModules(MODULES);
});

test("a job that fails says so and runs again; one still running is waited for, not doubled", async () => {
  const warned: string[] = [];
  const c = { ...sim.c, log: { ...sim.c.log, warn: (e: string, m: string) => void warned.push(`${e}: ${m}`) } };
  const bad = { name: "bad", run: async () => Promise.reject(new Error("no answer")) };
  await startJob(c, bad);
  await startJob(c, bad);
  assert.deepEqual(warned, ["bad_failed: no answer", "bad_failed: no answer"]);
});

test("the next read waits when a host's budget is low or used up, wherever the read ran", async () => {
  const every = sim.prc.cfg.prPollMs;
  const due = async (w: PrWatcher, ms: number) => await w.tick(nowMs() + ms);
  let read = () => {
    const resetAt = Temporal.Instant.fromEpochMilliseconds(nowMs() + 40 * 60_000).toString();
    const note = JSON.stringify({ read: 1, detailed: 0, rate: { remaining: 10, limit: 5000, resetAt } });
    jobRuns.insert(sim.db, { job: "pr-poll", at: nowMs(), status: "ok", note });
  };
  const low = new PrWatcher(sim.prc, () => read());
  assert.equal(await due(low, 0), true);
  assert.equal(await due(low, 39 * 60_000), false);
  read = () => {
    throw new ForgeError("GitHub's rate limit is used up: API rate limit exceeded");
  };
  sim.advance("1h");
  assert.equal(await due(low, 0), false, "it failed");
  assert.match(lastPoll(sim.db).failed?.why ?? "", /rate limit/, "a read that didn't record its failure has it recorded");
  const limited = await due(low, 14 * 60_000);
  assert.equal(limited, false);
  read = () => {
    sim.advance("1m");
    followPrs(sim.prc);
  };
  assert.equal(await due(low, 16 * 60_000), true);
  assert.equal(await due(low, 16 * 60_000 + every), true, "back to its usual pace");
});

test("work tied to a PR asks the git host about it only when the follower's last read is old, and never while reads fail", () => {
  sim.pr(4, { checks: [{ name: "lint", state: "fail", url: null }], changedFiles: 1 });
  followPrs(sim.prc);
  const round = getTicket(sim.db, getPr(sim.db, "acme/app#4")?.ticket as string);
  assert.ok(round);
  const asked = () => {
    const before = sim.gh.calls.state;
    prGoneBeforeStart({ db: sim.db, gh: sim.gh, log: sim.c.log }, "conductor", round);
    return sim.gh.calls.state - before;
  };
  assert.equal(asked(), 0, "just read");
  sim.advance("20m");
  assert.equal(asked(), 1, "the last read is old");
  jobRuns.insert(sim.db, { job: "pr-poll", at: nowMs(), status: "error", note: "GitHub: gh: HTTP 504" });
  assert.equal(asked(), 0, "the host isn't answering");
});

test("radar pr follow makes a read in a process of its own and records it", async () => {
  sim.db.prepare("DELETE FROM repos").run();
  await followApart(sim.c);
  assert.equal(typeof lastPoll(sim.db).at, "number", JSON.stringify(lastPoll(sim.db)));
});
