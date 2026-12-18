// Plugins: Claude Code's plugin format, read by Radar, with what each plugin and skill needs in `metadata.radar`
// (docs/plans/plugins.md). Installed plugins (~/.radar/plugins/) are a layer of skills and roles under your home and over
// Radar's own, so a role uses a plugin's skill as it uses a built-in one; `radar plugin` lists, checks and installs
// them. Without this module, plugins are folders nothing reads, and every other skill and role works as before.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { ROLE_NOTES } from "../cli/commands/role/show.ts";
import { HELP_SECTIONS } from "../cli/help.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { BRIEFING, GLANCE, OPERATING, SETUP_PROBLEMS } from "../context/briefing.ts";
import { SKILL_NOTES } from "../context/compile.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import { MCP_SOURCES } from "../harness/mcp.ts";
import { ROUTE_ADVISORS } from "../harness/routes.ts";
import { DEFAULT_DIRS, LAYER_SOURCES } from "../lib/layers.ts";
import type { Module } from "../lib/modules.ts";
import { AGENT_PATH } from "../lib/self.ts";
import { PLACEMENT_RULES } from "../machines/machines.ts";
import { NODE_SOURCES } from "../nodes/types.ts";
import { DOCTOR_CHECKS } from "../onboarding/doctor.ts";
import { BASH_RULES, HOME_WRITABLE } from "../policy/policy.ts";
import { UI_ROUTES } from "../ui/routes.ts";
import { syncBin } from "./bin.ts";
import { COMMANDS, HELP } from "./cli.ts";
import { PLUGINS_MIGRATIONS } from "./data/schema.ts";
import { draftsDir } from "./drafts.ts";
import { doctorChecks, setupProblems } from "./health.ts";
import { conductorJob } from "./jobs.ts";
import { pluginServers } from "./mcp.ts";
import { pluginNodeTypes } from "./nodes.ts";
import { pluginLayers } from "./plugins.ts";
import { adviseRoutes, briefing, placement, skillNotes } from "./ready.ts";
import { roleNote } from "./roles.ts";
import { ROUTES } from "./web.ts";

export default {
  id: "plugins",
  doc: "Plugins in Claude Code's format: their skills, roles, MCP servers and commands, checked against what each needs",
  register() {
    // Its skill for the lead (defaults/skills/), which goes when the module does.
    DEFAULT_DIRS.add(join(dirname(fileURLToPath(import.meta.url)), "defaults"));
    MODULE_SCHEMA.add(PLUGINS_MIGRATIONS, new URL("./data/migrations/", import.meta.url));
    LAYER_SOURCES.add(pluginLayers);
    MODULE_COMMANDS.add(...COMMANDS);
    HELP_SECTIONS.add(HELP);
    ROLE_NOTES.add(roleNote);
    SETUP_PROBLEMS.add(setupProblems);
    BRIEFING.add(briefing);
    CONDUCTOR_JOBS.add({ name: "plugin-jobs", run: (c) => conductorJob(c) });
    NODE_SOURCES.add(pluginNodeTypes);
    SKILL_NOTES.add(skillNotes);
    PLACEMENT_RULES.add(placement);
    // Last in the chain: what a ticket's skills need of a harness reorders whatever came before.
    ROUTE_ADVISORS.add({ id: "plugins", order: 90, advise: (q) => (q.home ? adviseRoutes(q.home, q) : null) });
    DOCTOR_CHECKS.add(doctorChecks);
    MCP_SOURCES.add(pluginServers);
    AGENT_PATH.add(syncBin);
    HOME_WRITABLE.add(draftsDir);
    UI_ROUTES.add(...ROUTES);
    BASH_RULES.add(
      {
        test: /\bradar\s+plugins?\s+(add|update|remove|rm|on|enable|approve)\b|\bradar\s+plugins?\s+config\s+\S+\s+[^\s-]/,
        reason:
          "adding, updating, removing or switching on a plugin, approving what it may use, and its settings, are the person's: tell them the command and why (radar plugin check <name> says what it needs)",
      },
      {
        test: /(^|[\s;&|(])RADAR_PLUGIN(_SERVICES)?=/,
        reason:
          "an agent can't run as a plugin: run its command with radar plugin run <plugin> <command>, which gives it what the person approved",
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
      "- *Plugins* (`plugins`): `radar plugin list|check|install|run|config <name>`, `radar plugin approve <name>` (the person's), `radar plugin draft|release <name>` (one of your own), `radar plugin off <name>`.",
    );
    OPERATING.add(
      "**Making tools of your own.** When the person asks for something they'll want again (a chart, a report, a check that recurs), or asks a second time for something you made, offer to make it a plugin, and make it only once they say yes. When a plugin a role uses can't run, `radar plugin check <name>` says what to do and who does it. The `plugins` skill has both.",
    );
  },
} satisfies Module;
