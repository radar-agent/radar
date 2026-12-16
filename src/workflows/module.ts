// Workflows: which role runs each stage of the work, per stream and repo (workflows.ts), so a stage's role is data the
// lead and the person change, not code. It binds stages through STAGE_ROLES, keeps every version of every workflow,
// and shows the flow with its numbers (`radar workflow`, the Flow page). Without this module every stage runs the role
// it names (src/tasks/stages.ts) and nothing else changes; its tables stay, unread.
import { MODULE_COMMANDS } from "../cli/command.ts";
import { GLANCE } from "../context/briefing.ts";
import { CAPABILITIES } from "../context/capabilities.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import { first, NEWS } from "../lead/wake.ts";
import { isPerson } from "../lib/actor.ts";
import type { Module } from "../lib/modules.ts";
import { BASH_RULES } from "../policy/policy.ts";
import { STAGE_ROLES } from "../tasks/stage-roles.ts";
import { UI_ROUTES } from "../ui/routes.ts";
import { WORKFLOW_COMMANDS } from "./cli.ts";
import { WORKFLOWS_MIGRATIONS } from "./data/schema.ts";
import { flowRoute, lockRoute, setRoute } from "./web.ts";
import { bindStage, listWorkflows } from "./workflows.ts";

export default {
  id: "workflows",
  doc: "which role runs each stage of the work, per stream and repo, with every version kept and the flow's numbers",
  register() {
    MODULE_SCHEMA.add(WORKFLOWS_MIGRATIONS, new URL("./data/migrations/", import.meta.url));
    STAGE_ROLES.add({ id: "workflows", bind: bindStage });
    MODULE_COMMANDS.add(...WORKFLOW_COMMANDS);
    UI_ROUTES.add(flowRoute, setRoute, lockRoute);
    CAPABILITIES.add({
      id: "workflows",
      area: "Roles",
      title: "Choose which role runs each stage of the work, per stream and repo",
      means:
        "Radar changes its workflows: which role builds, reviews, runs PR rounds or steps back, for a stream or a repo, with rules on the state the work is in (a PR that conflicts, a failing required check, open threads), a failing check's name, a label or the title. Every change is a version, kept with who made it and why, and any can be put back. A workflow you lock only you change.",
      control: "radar workflow lock|unlock <name>: yours",
      events: ["workflow_locked", "workflow_unlocked"],
      state: (c) => {
        const all = listWorkflows(c.db);
        const locked = all.filter((w) => w.locked).length;
        return { on: true, now: `${all.length} workflow${all.length === 1 ? "" : "s"}${locked ? `, ${locked} locked` : ""}` };
      },
    });
    NEWS.add({
      kind: "workflow_changed",
      text: (p, e) =>
        isPerson(e.actor)
          ? `The person changed the ${p.name} workflow (v${p.version}): ${first(String(p.why ?? ""), 200)}. radar workflow show ${p.name}`
          : null,
    });
    GLANCE.add(
      "- *Workflows*: `radar workflow` (which role runs each stage, per stream and repo), `radar workflow which [--stream s] [--repo r] [--ticket id]` (the role each stage runs for that work, and why), `radar workflow numbers [--since 30d]` (each stage's runs, tokens and what a ticket cost after it), `radar workflow repeats [--stage s]` (a stage's runs that keep running the same commands and change nothing by hand: each a script role to write, with the command that makes it). Change one with `radar workflow set <name> --stage <stage>=<role> [when state=<a,b> checks=<re> labels=<a,b> title=<re>]… [--streams a] [--repos x] --why \"…\"` (rules tried in order; the first that matches runs; `radar workflow states <stage>` lists the states a rule may test, such as a PR's conflict, behind, failing or threads); `history` and `restore` undo. A locked workflow is the person's.",
    );
    // Locking a workflow decides what the lead may change, so it's the person's. Matches flags between the words;
    // setLocked refuses an agent's actor too.
    BASH_RULES.add({
      test: /\bradar(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+workflows?(?:\s+-\S*(?:\s+[^\s-]\S*)?)*\s+(lock|unlock)\b/,
      reason: "locking or unlocking a workflow is the person's. Tell them what you'd lock or unlock, and why",
    });
  },
} satisfies Module;
