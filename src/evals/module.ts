// Evals: Radar measuring how its configurations and roles do, and improving them inside the person's limits
// (docs/plans/evals.md). The online scorecard (`radar eval scorecard`); the person's limits (the level, pins, the
// exploration budget) and the changes Radar applied or proposed (`radar improve`); the route advisor that puts an
// applied change first and gives experiments their share of the work (experiments.ts), on configurations or on
// versions of a role (versions.ts); the tuner, which proposes what to try on a role (tuning.ts); and each role's
// record of what was tried (history.ts). Without this module every role runs as written and nothing else changes; its
// tables stay, unread.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INVARIANT_RULES } from "../audit/invariant.ts";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { ROLE_NOTES } from "../cli/commands/role/show.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { GLANCE } from "../context/briefing.ts";
import { CAPABILITIES } from "../context/capabilities.ts";
import { MODULE_SCHEMA } from "../data/db.ts";
import { ROUTE_ADVISORS } from "../harness/routes.ts";
import { first, NEWS } from "../lead/wake.ts";
import { isPerson } from "../lib/actor.ts";
import { DEFAULT_DIRS } from "../lib/layers.ts";
import type { Module } from "../lib/modules.ts";
import { BASH_RULES } from "../policy/policy.ts";
import { ROLE_ADVISORS } from "../tasks/stage-roles.ts";
import { IMPROVE_COMMANDS } from "./cli/improve.ts";
import { evalScorecard } from "./cli.ts";
import { ALL, levelFor, PERSON_ONLY } from "./controls.ts";
import { EVALS_MIGRATIONS } from "./data/schema.ts";
import { adviseRoutes, evalsJob, NO_EXPERIMENT, stageTakes } from "./experiments.ts";
import { historyLine } from "./history.ts";
import { EVALS_INVARIANTS } from "./rules.ts";
import { adviseStage } from "./stages.ts";
import { tuneRoles } from "./tuning.ts";

const what = (p: Record<string, unknown>) => `${p.role}${p.type && p.type !== "*" ? ` (${p.type} work)` : ""}`;
/** What a change did, in words: a change to the role, or a configuration first. */
const did = (p: Record<string, unknown>) =>
  p.kind === "role"
    ? `changed the role: ${p.change}`
    : p.kind === "stage"
      ? `${p.after} runs ${p.stage}${p.workflow ? ` in the ${p.workflow} workflow` : ""}, was ${p.before}`
      : `${p.after} first, was ${p.before}`;

export default {
  id: "evals",
  doc: "how each configuration does on real work, and the changes Radar makes to how roles run, inside your limits",
  register() {
    MODULE_SCHEMA.add(EVALS_MIGRATIONS, new URL("./data/migrations/", import.meta.url));
    DEFAULT_DIRS.add(join(dirname(fileURLToPath(import.meta.url)), "defaults"));
    ROLE_NOTES.add((c, role) => historyLine(c.db, role));
    INVARIANT_RULES.add(...EVALS_INVARIANTS);
    CAPABILITIES.add({
      id: "improve",
      area: "Improving itself",
      title: "Tune its roles (prompt, description, skills, tools, budget, model) from tests on real work",
      means:
        "Radar tries one change at a time to a role, or another model for it, on a share of real tickets within your budget, against the role as it is. It applies what does better, tells you what got better and what got worse, records every try on the role (radar improve history <role>), and reverts a change that doesn't hold up. At propose, each winner waits in your inbox. A change that widens what a role may do (tools, MCP servers, services) is tried only with General's ceiling at drive.",
      control: "radar improve level off|propose|apply (per role too), pins and budget: yours to set",
      events: ["improve_level_set", "improve_pinned", "improve_unpinned", "improve_budget_set"],
      state: (c) => {
        const level = levelFor(c.db, ALL);
        const now = `radar improve level ${["off", "propose", "apply"][level]}`;
        return level === 2 ? { on: true, now } : { on: false, now, next: "the person sets radar improve level apply" };
      },
    });
    // After an advisor that chooses by ability, so its challengers come from what that one let through.
    ROUTE_ADVISORS.add({ id: "evals", order: 50, advise: (q) => adviseRoutes(q.db, q) });
    ROLE_ADVISORS.add({
      id: "evals",
      advise: (q) => adviseStage(q.db, q, (e, ticket) => stageTakes(q.db, e, ticket), Boolean(q.ticket?.labels.includes(NO_EXPERIMENT))),
    });
    CONDUCTOR_JOBS.add({
      name: "evals",
      run: (c) => {
        const s = evalsJob(c.db, undefined, c.home);
        if (s) {
          const filed = tuneRoles(c.db, c.home);
          if (filed.length) c.log.info("evals.tuning", `filed tuning ${filed.join(", ")}`);
        }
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
            : `Radar improved how ${what(p)} runs (${p.id}): ${did(p)}. ${first(String(p.report ?? ""), 300)} Tell the person in your words, with what got better and what got worse; they undo it with radar improve revert ${p.id} --why "…", or keep a role as written with radar improve pin <role>`,
      },
      {
        kind: "improvement_proposed",
        quiet: true,
        text: (p) =>
          `Radar found a change that does better for ${what(p)} (${p.id}): ${did(p)}. ${first(String(p.report ?? ""), 300)} ${p.waits ? `It waits for the person because ${p.waits}` : "The level is propose, so it waits for the person"}: tell them (radar improve accept|reject ${p.id})`,
      },
      {
        kind: "experiment_started",
        quiet: true,
        text: (p) =>
          p.kind === "role"
            ? `Radar is trying a version of ${p.role} (${p.id}): ${p.change}, because ${first(String(p.why ?? ""), 200)}. It runs on some of ${p.role}'s work against the role as written, inside the exploration budget; radar improve history ${p.role} shows how it goes`
            : p.kind === "stage"
              ? `Radar is trying ${p.change} (${p.id}), because ${first(String(p.why ?? ""), 200)}. It runs some of that stage's work, inside the exploration budget; radar improve history ${p.challenger} shows how it goes`
              : `Radar started an A/B test (${p.id}): ${p.challenger} against ${p.incumbent} on some of ${p.role}'s ${p.type && p.type !== "*" ? `${p.type} ` : ""}work${p.why ? `, because ${first(String(p.why), 200)}` : ""}, inside the exploration budget. Nothing to do; it reports what it finds`,
      },
      {
        kind: "exploration_over_budget",
        quiet: true,
        text: (p) =>
          `Experiments went past the exploration budget on ${p.account}: ${Math.round(Number(p.share) * 100)}% of its tokens over the last week, against ${Math.round(Number(p.budget) * 100)}%. Challengers get no more work there until it's back under; nothing is wrong. Tell the person if it matters to them (the budget is theirs: radar improve budget)`,
      },
      {
        kind: "improvement_reverted",
        text: (p, e) =>
          isPerson(e.actor)
            ? null
            : `Radar undid ${p.id} on ${what(p)}: ${p.kind === "role" ? "the role has back what it changed" : p.kind === "stage" ? `${p.before} runs the stage again` : `back to ${p.before} first`}. Why: ${first(String(p.why ?? ""), 200)}. Tell the person`,
      },
    );
    GLANCE.add(
      "- *How configurations do*: `radar eval scorecard [--role coder] [--since 30d]` (real runs per role, task type and configuration: handed back, rounds, tokens, cost, time; different configurations got different work, so it points at what's worth testing).",
      '- *Radar improving itself*: `radar improve` (the tests running, the changes in effect, what waits for the person, and their limits; `radar improve why <id>` explains one). `radar improve history <role>` is everything tried on a role: what changed, why, what got better and what got worse. Try one change to a role on real work with `radar improve try <role> --append-prompt "…"|--prompt|--description|--skills|--tools|--budget … --why "what it should improve"`, or other configurations for it with `radar improve try <role> --models "<configuration> …" [--type docs] --why "…"` (the tuner proposes these too); `radar improve stop <exp-…>` ends a test. Undo a change with `radar improve revert <id> --why "…"`; the level, pins, budget and deciding a proposal are the person\'s.',
    );
    // The limits on Radar changing itself are the person's: an agent setting them would set its own limits. Matches
    // flags between the words; src/evals/controls.ts and improve.ts refuse an agent's actor too.
    BASH_RULES.add({
      test: /\bradar(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+improve(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+(level|pin|unpin|budget|accept|reject)\b/,
      reason: `${PERSON_ONLY}, and deciding a change it proposed is theirs too. Tell them what you'd change and why (they run radar improve level|pin|budget|accept|reject)`,
    });
  },
} satisfies Module;
