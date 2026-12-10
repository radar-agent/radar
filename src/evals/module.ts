// Evals: Radar measuring how its configurations, roles and skills do, and improving them inside the person's limits
// (docs/plans/evals.md). The online scorecard (`radar eval scorecard`); the person's limits (the level, pins, the
// exploration budget) and the changes Radar applied or proposed (`radar improve`), with the route advisor that puts an
// applied change first, and the A/B tests on real work that find changes (experiments.ts). Without this module every role runs on its routes as written and nothing else changes; its
// tables stay, unread.
import { INVARIANT_RULES } from "../audit/invariant.ts";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { GLANCE } from "../context/briefing.ts";
import { CAPABILITIES } from "../context/capabilities.ts";
import { MODULE_SCHEMA } from "../data/db.ts";
import { ROUTE_ADVISORS } from "../harness/routes.ts";
import { first, NEWS } from "../lead/wake.ts";
import { isPerson } from "../lib/actor.ts";
import type { Module } from "../lib/modules.ts";
import { BASH_RULES } from "../policy/policy.ts";
import { IMPROVE_COMMANDS } from "./cli/improve.ts";
import { evalScorecard } from "./cli.ts";
import { ALL, levelFor, PERSON_ONLY } from "./controls.ts";
import { EVALS_MIGRATIONS } from "./data/schema.ts";
import { adviseRoutes, evalsJob } from "./experiments.ts";
import { EVALS_INVARIANTS } from "./rules.ts";

const what = (p: Record<string, unknown>) => `${p.role}${p.type && p.type !== "*" ? ` (${p.type} work)` : ""}`;

export default {
  id: "evals",
  doc: "how each configuration does on real work, and the changes Radar makes to how roles run, inside your limits",
  register() {
    MODULE_SCHEMA.add(EVALS_MIGRATIONS);
    INVARIANT_RULES.add(...EVALS_INVARIANTS);
    CAPABILITIES.add({
      id: "improve",
      area: "Improving itself",
      title: "Change which model a role tries first, from A/B tests on real work",
      means:
        "Radar tests challengers on a share of real tickets within your budget, applies what wins, tells you with the numbers, and reverts a change that doesn't hold up. At propose, each winner waits in your inbox.",
      control: "radar improve level off|propose|apply (per role too), pins and budget: yours to set",
      events: ["improve_level_set", "improve_pinned", "improve_unpinned", "improve_budget_set"],
      state: (c) => {
        const level = levelFor(c.db, ALL);
        const now = `radar improve level ${["off", "propose", "apply"][level]}`;
        return level === 2 ? { on: true, now } : { on: false, now, next: "the person sets radar improve level apply" };
      },
    });
    ROUTE_ADVISORS.add({ id: "evals", advise: (q) => adviseRoutes(q.db, q) });
    CONDUCTOR_JOBS.add({
      name: "evals",
      run: (c) => {
        const s = evalsJob(c.db);
        if (s && (s.won.length || s.lost.length || s.stopped.length || s.reverted.length))
          c.log.info(
            "evals.settled",
            `experiments won ${s.won.join(", ") || "none"}, lost ${s.lost.join(", ") || "none"}, stopped ${s.stopped.join(", ") || "none"}; reverted ${s.reverted.join(", ") || "none"}`,
          );
      },
    });
    MODULE_COMMANDS.add(evalScorecard, ...IMPROVE_COMMANDS);
    NEWS.add(
      {
        kind: "improvement_applied",
        quiet: true,
        text: (p, e) =>
          isPerson(e.actor)
            ? null
            : `Radar improved how ${what(p)} runs (${p.id}): ${p.after} first, was ${p.before}. ${first(String(p.report ?? ""), 300)} Tell the person in your words, with the numbers; they undo it with radar improve revert ${p.id} --why "…", or keep a role as written with radar improve pin <role>`,
      },
      {
        kind: "improvement_proposed",
        quiet: true,
        text: (p) =>
          `Radar found a better configuration for ${what(p)} (${p.id}): ${p.after}, now ${p.before}. ${first(String(p.report ?? ""), 300)} The level is propose, so it waits for the person: tell them (radar improve accept|reject ${p.id})`,
      },
      {
        kind: "experiment_started",
        quiet: true,
        text: (p) =>
          `Radar started an A/B test (${p.id}): ${p.challenger} against ${p.incumbent} on some of ${p.role}'s ${p.type} work, inside the exploration budget. Nothing to do; it reports what it finds`,
      },
      {
        kind: "improvement_reverted",
        text: (p, e) =>
          isPerson(e.actor)
            ? null
            : `Radar undid ${p.id} on ${what(p)}: back to ${p.before} first. Why: ${first(String(p.why ?? ""), 200)}. Tell the person`,
      },
    );
    GLANCE.add(
      "- *How configurations do*: `radar eval scorecard [--role coder] [--since 30d]` (real runs per role, task type and configuration: handed back, rounds, tokens, cost, time; different configurations got different work, so it points at what's worth testing).",
      '- *Radar improving itself*: `radar improve` (the A/B tests running, the changes in effect, what waits for the person, and their limits; `radar improve why <id>` explains one). Undo a change with `radar improve revert <id> --why "…"`; the level, pins, budget and deciding a proposal are the person\'s.',
    );
    // The limits on Radar changing itself are the person's: an agent setting them would set its own limits. Matches
    // flags between the words; src/evals/controls.ts and improve.ts refuse an agent's actor too.
    BASH_RULES.add({
      test: /\bradar(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+improve(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+(level|pin|unpin|budget|accept|reject)\b/,
      reason: `${PERSON_ONLY}, and deciding a change it proposed is theirs too. Tell them what you'd change and why (they run radar improve level|pin|budget|accept|reject)`,
    });
  },
} satisfies Module;
