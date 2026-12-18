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
      "- *Plugins*: `radar plugin list` (each installed plugin and whether it's ready here), `radar plugin check <name> [--harness h]` (what it and each of its skills needs, and the exact commands that make it ready), `radar plugin install <name>` (its packages and setup, into its own data folder), `radar plugin run <name> <command> [args]` (one of its commands, with its packages and settings), `radar plugin config <name>` (its settings and whether each is set), `radar plugin approve <name>` (what it asks to use of the person's connected services, like an app's permissions: only the person approves, and again whenever it asks for more; until then its commands use none of them and it isn't ready), `radar plugin revoke <name>` (take that back), `radar plugin jobs` (plugins' recurring jobs and when each is next due), `radar plugin runs [<name>]` (commands run in the background for jobs and pages, and how each ended; `--log <run>` for one's output), `radar plugin refresh <name> [<page>]` (build a plugin's page again now), `radar plugin draft <name> --description \"…\"` and `radar plugin check <name> --draft` (a plugin of your own, being made), `radar plugin release <name> [--yes]` (put your draft in use; after the first time it shows what changed), `radar plugin off <name>` (switch one off without removing it, when it misbehaves; only the person switches it back on). Every plugin, skill and role is tagged where it came from: built-in, added (the person's), yours (the person wrote it), made by Radar. A plugin's skills are `<plugin>:<skill>`; a role uses them by naming the plugin (`--plugins`) or the skill, and a ticket by `radar new … --skills <a,b>`, which runs it where they can run.",
    );
    OPERATING.add(
      "**Making tools of your own.** When the person asks for something they'll want again (a chart, a report, something to track, a check that recurs), or asks a second time for something you made before, offer to make it a plugin: say in a sentence what it would do, what it needs (programs, keys, a schedule), and that it then runs the same way every time. Make it only once they say yes. Then file one ticket for it with `--skills plugin-maker:make` (the skill has the steps: draft, scripts, a test run, check); when it hands back, read the draft (`radar plugin check <name> --draft`, and its diff), `radar plugin release <name>`, install what it needs (`radar plugin install <name>`; ask the person for programs, keys and their approval of the services it uses (`radar plugin approve <name>`) with the exact command), give the roles that need it the plugin, and do one real run before you tell the person it's ready. To change it later, file a ticket on the draft, then `radar plugin release <name>` shows what changed and `--yes` moves it. Something smaller than a plugin, instructions with no scripts, is a skill: `radar skill new`. A plugin for one team's data and accounts is never built in: it's the person's, in their home.",
    );
    OPERATING.add(
      '**Plugins that aren\'t ready.** When a plugin a role uses can\'t run ("Needs fixing" names it, a worker hands back saying so, or `radar plugin run` stops), run `radar plugin check <name>`: it ends with what to do, each line saying who does it. What says `you or Radar` you do yourself (`radar plugin install <name>`). What says `you` is the person\'s (a program for the whole machine, a setting or key, connecting a service): ask them in the inbox with the exact command and what it unblocks, never a vague "set it up". Then check again.',
    );
  },
} satisfies Module;
