// Plugins: Claude Code's plugin format, read by Radar, with what each plugin and skill needs in `metadata.radar`
// (docs/plans/plugins.md). Installed plugins (~/.radar/plugins/) are a layer of skills and roles under your home and over
// Radar's own, so a role uses a plugin's skill as it uses a built-in one; `radar plugin` lists, checks and installs
// them. Without this module, plugins are folders nothing reads, and every other skill and role works as before.
import { MODULE_COMMANDS } from "../cli/command.ts";
import { ROLE_NOTES } from "../cli/commands/role/show.ts";
import { HELP_SECTIONS } from "../cli/help.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { BRIEFING, GLANCE, OPERATING, SETUP_PROBLEMS } from "../context/briefing.ts";
import { SKILL_NOTES } from "../context/compile.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import { MCP_SOURCES } from "../harness/mcp.ts";
import { ROUTE_ADVISORS } from "../harness/routes.ts";
import { LAYER_SOURCES } from "../lib/layers.ts";
import type { Module } from "../lib/modules.ts";
import { AGENT_PATH } from "../lib/self.ts";
import { PLACEMENT_RULES } from "../machines/machines.ts";
import { DOCTOR_CHECKS } from "../onboarding/doctor.ts";
import { BASH_RULES } from "../policy/policy.ts";
import { syncBin } from "./bin.ts";
import { COMMANDS, HELP } from "./cli.ts";
import { PLUGINS_MIGRATIONS } from "./data/schema.ts";
import { doctorChecks, setupProblems } from "./health.ts";
import { conductorJob } from "./jobs.ts";
import { pluginServers } from "./mcp.ts";
import { pluginLayers } from "./plugins.ts";
import { adviseRoutes, briefing, placement, skillNotes } from "./ready.ts";
import { roleNote } from "./roles.ts";

export default {
  id: "plugins",
  doc: "Plugins in Claude Code's format: their skills, roles, MCP servers and commands, checked against what each needs",
  register() {
    MODULE_SCHEMA.add(PLUGINS_MIGRATIONS);
    LAYER_SOURCES.add(pluginLayers);
    MODULE_COMMANDS.add(...COMMANDS);
    HELP_SECTIONS.add(HELP);
    ROLE_NOTES.add(roleNote);
    SETUP_PROBLEMS.add(setupProblems);
    BRIEFING.add(briefing);
    CONDUCTOR_JOBS.add({ name: "plugin-jobs", run: (c) => conductorJob(c) });
    SKILL_NOTES.add(skillNotes);
    PLACEMENT_RULES.add(placement);
    ROUTE_ADVISORS.add({ id: "plugins", advise: (q) => (q.home ? adviseRoutes(q.home, q) : null) });
    DOCTOR_CHECKS.add(doctorChecks);
    MCP_SOURCES.add(pluginServers);
    AGENT_PATH.add(syncBin);
    BASH_RULES.add(
      {
        test: /\bradar\s+plugins?\s+(add|update|remove|rm)\b|\bradar\s+plugins?\s+config\s+\S+\s+[^\s-]/,
        reason:
          "adding, updating or removing a plugin, and its settings, are the person's: tell them the command and why (radar plugin check <name> says what it needs)",
      },
      {
        test: /\bradar\s+plugins?\s+install\b[^\n]*--programs\b/,
        reason:
          "installing a program for the whole machine is the person's: tell them the command radar plugin check <name> shows, and why. radar plugin install <name> (without --programs) installs what goes into the plugin's own folder",
      },
      {
        test: /\b(brew|apt-get|apt|dnf|yum|winget|port)\s+(install|reinstall|upgrade)\b|\bnpm\s+(i|install)\b[^\n]*\s(-g|--global)\b/,
        reason:
          "installing a program for the whole machine is the person's: tell them which program and why. A plugin's needs come with their command: radar plugin check <name>",
      },
    );
    GLANCE.add(
      "- *Plugins*: `radar plugin list` (each installed plugin and whether it's ready here), `radar plugin check <name> [--harness h]` (what it and each of its skills needs, and the exact commands that make it ready), `radar plugin install <name>` (its packages and setup, into its own data folder), `radar plugin run <name> <command> [args]` (one of its commands, with its packages and settings), `radar plugin config <name>` (its settings and whether each is set), `radar plugin jobs` (plugins' recurring jobs and when each is next due). A plugin's skills are `<plugin>:<skill>`; a role uses them by naming the plugin (`--plugins`) or the skill, and a ticket by `radar new … --skills <a,b>`, which runs it where they can run.",
    );
    OPERATING.add(
      '**Plugins that aren\'t ready.** When a plugin a role uses can\'t run ("Needs fixing" names it, a worker hands back saying so, or `radar plugin run` stops), run `radar plugin check <name>`: it ends with what to do, each line saying who does it. What says `you or Radar` you do yourself (`radar plugin install <name>`). What says `you` is the person\'s (a program for the whole machine, a setting or key, connecting a service): ask them in the inbox with the exact command and what it unblocks, never a vague "set it up". Then check again.',
    );
  },
} satisfies Module;
