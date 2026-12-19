import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setWorkflow } from "../../src/workflows/workflows.ts";
import { g } from "../helpers.ts";
import type { Incident } from "../sim.ts";

const LEAD = "agent:lead";
const routeOf = (sim: Parameters<Incident["run"]>[0], id: string) =>
  (sim.db.prepare("SELECT route FROM workers WHERE ticket = ? ORDER BY epoch DESC").get(id) as { route: string }).route;
const stepBacks = (sim: Parameters<Incident["run"]>[0]) =>
  (sim.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE stage = 'stepback'").get() as { n: number }).n;

// A script role's round (a rebase onto the base) runs no model on the PR's findings: it isn't a round toward stepping
// back for not converging. Only rounds a model ran count toward the budget.
export default {
  id: "script-rounds-step-back",
  incident:
    "2026-12-18: a PR stepped back for '3 rounds without converging' with no finding and no check rounds: its three " +
    "rounds were a rebase script's, each only moving the branch onto a base that had moved again.",
  start: { start: "2026-12-18T09:00:00Z", prShepherdOn: ["reviews", "checks", "conflicts", "behind"] },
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
    g(sim.w.clone, "branch", "radar/rd-150");

    // The base keeps moving; each time the PR is behind and a round follows. Each rebase left a new head, so the script
    // hasn't spent its go: it runs every round, and no model is spent on a rebase.
    let t = "";
    const ran: string[] = [];
    for (let i = 1; i <= 5; i++) {
      sim.pr(150, {
        mergeState: "BEHIND",
        changedFiles: 3,
        headSha: String(i).repeat(40),
        updatedAt: `2026-12-18T${String(9 + i).padStart(2, "0")}:00:00Z`,
      });
      sim.sync();
      t = sim.prTicket(150) as string;
      assert.equal(stepBacks(sim), 0, `no step-back before round ${i}: only rounds a model ran count toward one`);
      assert.deepEqual(await sim.nextStart("30m"), [t], `round ${i} starts`);
      ran.push(routeOf(sim, t) === "script" ? "script" : "model");
      sim.end(t, { done: true });
      sim.advance("10m");
    }
    assert.deepEqual(ran, ["script", "script", "script", "script", "script"]);
    sim.pr(150, { mergeState: "BEHIND", changedFiles: 3, headSha: "6".repeat(40), updatedAt: "2026-12-18T15:00:00Z" });
    sim.sync();
    assert.equal(stepBacks(sim), 0, "five rounds, none of them a model's: none counts toward the budget of three");
    const rounds = sim.db.prepare("SELECT payload FROM events WHERE kind = 'pr_round'").all() as { payload: string }[];
    assert.deepEqual(
      rounds.map((r) => Boolean((JSON.parse(r.payload) as { script?: boolean }).script)),
      [true, true, true, true, true],
      "each script round is marked as one",
    );
  },
} satisfies Incident;
