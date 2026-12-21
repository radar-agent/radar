import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { patchTicket } from "../../src/tasks/tickets.ts";
import { setWorkflow } from "../../src/workflows/workflows.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const LEAD = "agent:lead";
const behind = { mergeState: "BEHIND" as const, changedFiles: 3 };
const roleOf = (sim: Parameters<Incident["run"]>[0], id: string) =>
  (sim.db.prepare("SELECT role, route FROM workers WHERE ticket = ? ORDER BY epoch DESC").get(id) as { role: string; route: string }).route;

// A hand-written round brief is the lead's record, kept apart from Radar's reads: a script role's round leaves it
// waiting for the next round a model runs, regenerating the read never drops it, and a model's round uses it up.
export default {
  id: "hand-brief-script-round",
  incident:
    "2026-12-15: the lead queued a round with its own brief (radar pr round --brief) on a PR that was also behind; the " +
    "workflow's rebase rule ran a script role instead, which handed back, and the next read rewrote the brief: the lead's " +
    "words never reached a model. Text the lead appended to a round's brief went the same way at the next round.",
  start: { start: "2026-12-15T09:00:00Z", prShepherdOn: ["reviews", "checks", "conflicts", "behind"] },
  async run(sim) {
    mkdirSync(sim.w.home.roles, { recursive: true });
    writeFileSync(
      join(sim.w.home.roles, "rebase.md"),
      "---\ndescription: rebase, for the tests\nscript: true\ntools: [bash, read]\n---\ngit fetch origin\n",
    );
    setWorkflow(
      sim.db,
      sim.w.home,
      LEAD,
      "rebase-first",
      { stages: { "pr-round": [{ role: "rebase", when: { state: ["behind"] } }] } },
      "rebase behind PRs with the script",
    );
    g(sim.w.clone, "branch", "radar/rd-140");

    sim.pr(140, behind);
    sim.sync();
    const t = sim.prTicket(140) as string;
    const scope = "Also rename the retryOnce flag to retryOnFailure everywhere, and update the docs page that names it.";
    sim.round(140, scope);
    assert.ok(sim.get(t).brief.includes(scope));

    // The rebase rule runs the script role: it never reads a brief.
    assert.deepEqual(await sim.nextStart(), [t]);
    assert.equal(roleOf(sim, t), "script");
    sim.end(t, { done: true });
    assert.ok(sim.queued(t), "the lead's brief still waits for a model: the round is queued again at once");

    // The rebase pushed: a new read. The lead's words stay, the read is replaced.
    sim.advance("2m");
    sim.pr(140, { changedFiles: 3, headSha: "b".repeat(40), updatedAt: "2026-12-15T09:05:00Z" });
    sim.sync();
    assert.ok(sim.get(t).brief.startsWith(scope), "regenerating the read never drops the lead's brief");
    assert.equal(sim.get(t).brief.split("<!-- radar:round -->").length - 1, 1);

    // The next run is a model's (a script never runs twice in a row), and it uses the brief up.
    assert.deepEqual(await sim.nextStart(), [t]);
    assert.notEqual(roleOf(sim, t), "script");
    sim.end(t, { done: true });

    // The lead appends to the round ticket's brief while its run follows the PR. The next read files a round on new
    // findings: the lead's first brief is used and done, the appended text leads the new brief, ahead of Radar's read.
    assert.ok(!sim.queued(t) && !sim.get(t).claimed_by, "no round waits: its run follows the PR");
    const extra = "Keep the e2e fix inside holds.spec.ts; don't touch the fixtures.";
    patchTicket(sim.db, LEAD, t, { brief: `${sim.get(t).brief}\n\n${extra}` });
    sim.advance("10m");
    sim.pr(140, { changedFiles: 3, checks: [{ name: "e2e", state: "fail", url: null }], updatedAt: "2026-12-15T09:20:00Z" });
    sim.sync();
    assert.ok(sim.queued(t), "the next round waits for a worker");
    assert.ok(!sim.get(t).brief.includes(scope), "used once by a model's round, it's done");
    assert.ok(sim.get(t).brief.startsWith(extra), "appended guidance survives the next round's brief, ahead of Radar's read");
    assert.match(sim.get(t).brief, /Check failing: e2e/);

    // A run that fails before handing back hasn't used it: the brief written afresh at the next read still leads with it.
    assert.deepEqual(await sim.nextStart(), [t]);
    sim.end(t, { exit: 1, why: "the checkout's setup step failed (exit 1)", ms: 20_000 });
    sim.advance("1m");
    sim.pr(140, { changedFiles: 3, checks: [{ name: "lint", state: "fail", url: null }], updatedAt: "2026-12-15T09:25:00Z" });
    sim.sync();
    assert.ok(sim.get(t).brief.startsWith(extra), "a run that failed before handing back hasn't used it");
    assert.match(sim.get(t).brief, /Check failing: lint/);

    // A model's round that hands back uses it; the round after is briefed from Radar's read alone.
    assert.deepEqual(await sim.nextStart("30m"), [t]);
    sim.end(t, { done: true });
    assert.equal(sim.get(t).status, "in_progress", "handed back: its run follows the PR");
    sim.advance("10m");
    sim.pr(140, { changedFiles: 3, checks: [{ name: "typecheck", state: "fail", url: null }], updatedAt: "2026-12-15T10:30:00Z" });
    sim.sync();
    assert.ok(sim.queued(t), "the next round waits for a worker");
    assert.ok(!sim.get(t).brief.includes(extra), "the run that handed back used it");
    assert.ok(sim.get(t).brief.startsWith("<!-- radar:round -->"), "nothing waiting: Radar's read is the whole brief");
  },
} satisfies Incident;
