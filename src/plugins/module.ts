// Plugins: Claude Code's plugin format, read by Radar, with what each plugin and skill needs in `metadata.radar`
// (docs/plans/plugins.md). Installed plugins (~/.radar/plugins/) are a layer of skills and roles under your home and over
// Radar's own, so a role uses a plugin's skill as it uses a built-in one; `radar plugin` lists, checks and installs
// them. Without this module, plugins are folders nothing reads, and every other skill and role works as before.
import { MODULE_COMMANDS } from "../cli/command.ts";
import { ROLE_NOTES } from "../cli/commands/role/show.ts";
import { HELP_SECTIONS } from "../cli/help.ts";
import { GLANCE } from "../context/briefing.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import { LAYER_SOURCES } from "../lib/layers.ts";
import type { Module } from "../lib/modules.ts";
import { COMMANDS, HELP } from "./cli.ts";
import { PLUGINS_MIGRATIONS } from "./data/schema.ts";
import { pluginLayers } from "./plugins.ts";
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
    GLANCE.add(
      "- *Plugins*: `radar plugin list` (each installed plugin and whether it's ready here), `radar plugin check <name> [--harness h]` (what it and each of its skills needs, and what would make it ready). A plugin's skills are `<plugin>:<skill>`; a role uses them by naming the plugin (`--plugins`) or the skill.",
    );
  },
} satisfies Module;
