import assert from "node:assert/strict";
import { consoleLogger } from "../../src/lib/log.ts";
import { perform } from "../../src/resources/registry.ts";
import { holdStream, resumeStream } from "../../src/tasks/autonomy.ts";
import { createStream } from "../../src/tasks/streams.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const PERSON = "human:sim";
const LEAD = "agent:lead";
const conflict = { mergeable: "CONFLICTING" as const, mergeState: "DIRTY" as const, changedFiles: 2 };

// A stream holds its new work. Its open PRs' rounds still run, unless the hold is --all; then each PR's waiting text
// names the hold.
export default {
  id: "held-stream-pr-rounds",
  incident:
    "2026-12-07: the lead held a stream after starved nags; for over two days the rounds on its five open PRs (conflicts) and a step-back sat in todo, and the PRs page said only that there was something to fix.",
  start: { start: "2026-12-04T15:00:00Z", poolSize: 4, maxWorkers: 3, autonomy: 2 }, // the lead plans (level 2)
  async run(sim) {
    const ctx = (actor: string) => ({ db: sim.db, home: sim.w.home, cfg: sim.c.cfg, log: consoleLogger("t", "off"), actor });
    createStream(sim.db, PERSON, 3, "invariant", { title: "Invariant", match: { repos: ["clone"] } });
    for (const n of [300, 301]) g(sim.w.clone, "branch", `radar/rd-${n}`);

    // The lead holds the stream: new work only. A ticket the person queued waits; the PR's round on a conflict starts.
    const fresh = sim.ticket("Audit trail export").id;
    holdStream(ctx(LEAD), LEAD, "invariant", { why: "nothing new until the release" });
    sim.pr(300, conflict);
    sim.sync();
    const round = sim.prTicket(300) as string;
    assert.deepEqual(await sim.nextStart(), [round], "the round on the open PR starts in the held stream");
    assert.equal(sim.get(fresh).status, "todo", "new work waits for the hold");
    const view = perform(ctx(PERSON), "pr", "get", { id: "acme/app#300" }) as { waiting: string; hold: { stops: boolean; all: boolean } };
    assert.equal(view.hold.stops, false, "a new-work hold doesn't stop the PR's rounds");
    assert.doesNotMatch(view.waiting, /^held:/);
    sim.end(round, { done: true });

    // The person holds everything, until midnight. A conflict on another PR: its round waits, and says why.
    holdStream(ctx(PERSON), PERSON, "invariant", { why: "freeze: release day", until: Date.parse("2026-12-05T00:00:00Z"), all: true });
    sim.advance("5m");
    sim.pr(301, conflict);
    sim.sync();
    const waits = sim.prTicket(301) as string;
    assert.equal(sim.get(waits).status, "todo");
    assert.deepEqual(await sim.run("10m"), [], "held with --all: nothing starts, the round included");
    const held = perform(ctx(PERSON), "pr", "get", { id: "acme/app#301" }) as { waiting: string; hold: { stops: boolean; by: string } };
    assert.equal(held.hold.stops, true);
    assert.equal(held.hold.by, PERSON);
    assert.match(held.waiting, /^held: stream invariant until \S+ — freeze: release day · /, "the PR's waiting text names the hold");
    assert.deepEqual(sim.violations(), [], "no invariant breaks: the round ran under a new-work hold, nothing under --all");

    // Resumed: the round starts.
    resumeStream(ctx(PERSON), PERSON, "invariant");
    const started = await sim.nextStart();
    assert.ok(started.includes(waits), "resumed: the round starts");
  },
} satisfies Incident;
