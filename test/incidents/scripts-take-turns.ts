import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chooseRole } from "../../src/tasks/stage-roles.ts";
import { setWorkflow } from "../../src/workflows/workflows.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const LEAD = "agent:lead";
type Sim = Parameters<Incident["run"]>[0];
const lastRun = (sim: Sim, id: string) =>
  sim.db.prepare("SELECT role, route FROM workers WHERE ticket = ? ORDER BY epoch DESC").get(id) as { role: string; route: string };
const scriptRole = (sim: Sim, name: string, body: string) =>
  writeFileSync(
    join(sim.w.home.roles, `${name}.md`),
    `---\ndescription: ${name}, for the tests\nscript: true\ntools: [bash, read]\n---\n${body}\n`,
  );

// A script that can't move the work it's chosen for gives way once it has had its go: it isn't chosen again until a
// model runs or the work moves (a push, a new head). Two scripts on one stage used to take turns, each "not twice in a
// row". A rule's labels are the work's too: a label a script puts on the PR is one a rule can test.
export default {
  id: "scripts-take-turns",
  incident:
    "2026-12-17: a PR conflicted with its base and had a failing check. The workflow's rebase script (on conflict or behind) " +
    "could only label the PR needs-fix, and a triage script (on failing) handed on; the two took turns, each never twice " +
    "in a row, for eight rounds until the person sent conflicts to the fixer. A rule testing labels=needs-fix never " +
    "matched: rules read only the ticket's labels, and the label was on the PR.",
  start: { start: "2026-12-17T13:00:00Z", prShepherdOn: ["reviews", "checks", "conflicts", "behind"] },
  async run(sim) {
    mkdirSync(sim.w.home.roles, { recursive: true });
    scriptRole(sim, "rebase", "radar pr label --add needs-fix");
    scriptRole(sim, "triage", "radar pr checks");
    setWorkflow(
      sim.db,
      sim.w.home,
      LEAD,
      "pr-rounds",
      {
        stages: {
          "pr-round": [
            { role: "rebase", when: { state: ["conflict", "behind"] } },
            { role: "triage", when: { state: ["failing"] } },
          ],
        },
      },
      "scripts first, then the stage's own role",
    );
    g(sim.w.clone, "branch", "radar/rd-150");
    const red = {
      mergeState: "DIRTY" as const,
      mergeable: "CONFLICTING" as const,
      checks: [{ name: "e2e", state: "fail" as const, url: null }],
    };
    sim.pr(150, { ...red, changedFiles: 4 });
    sim.sync();
    const t = sim.prTicket(150) as string;

    // The rebase script runs first. It can't resolve a conflict: it labels the PR and hands back, head unchanged.
    assert.deepEqual(await sim.nextStart(), [t]);
    assert.equal(lastRun(sim, t).role, "rebase");
    sim.end(t, { done: true });
    sim.advance("2m");
    sim.pr(150, { ...red, changedFiles: 4, labels: ["needs-fix"], updatedAt: "2026-12-17T13:03:00Z" });
    sim.sync();

    // The triage script has its go, and hands back.
    assert.deepEqual(await sim.nextStart("10m"), [t]);
    assert.equal(lastRun(sim, t).role, "triage");
    sim.end(t, { done: true });
    sim.advance("2m");
    sim.pr(150, { ...red, changedFiles: 4, labels: ["needs-fix"], updatedAt: "2026-12-17T13:15:00Z" });
    sim.sync();

    // Neither script moved the work, so neither runs again: the stage's own role, a model, gets it.
    assert.deepEqual(await sim.nextStart("10m"), [t]);
    assert.ok(!["rebase", "triage"].includes(lastRun(sim, t).role), `a model runs, not ${lastRun(sim, t).role}`);
    assert.notEqual(lastRun(sim, t).route, "script");
    sim.end(t, { done: true });

    // Once a model has run, a script may have its go again: rounds and rebases later in the PR's life still use it.
    const ticket = sim.get(t);
    assert.equal(chooseRole({ db: sim.db, home: sim.w.home }, { ticket }).role, "rebase");

    // A rule's labels test the PR's labels too: a needs-fix rule ahead of the scripts sends the work to the fixer.
    writeFileSync(join(sim.w.home.roles, "pr-fixer.md"), "---\ndescription: fixes PRs, for the tests\n---\nFix the PR.\n");
    setWorkflow(
      sim.db,
      sim.w.home,
      LEAD,
      "pr-rounds",
      {
        stages: {
          "pr-round": [
            { role: "pr-fixer", when: { labels: ["needs-fix"] } },
            { role: "rebase", when: { state: ["conflict", "behind"] } },
          ],
        },
      },
      "labelled PRs go to the fixer",
    );
    assert.equal(chooseRole({ db: sim.db, home: sim.w.home }, { ticket: sim.get(t) }).role, "pr-fixer");
  },
} satisfies Incident;
