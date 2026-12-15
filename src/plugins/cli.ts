// The plugins module's commands (src/plugins/cli/) and its section of `radar help`.
import { UsageError } from "../cli/args.ts";
import { type Command, defineCommand, runIn } from "../cli/command.ts";
import type { Section } from "../cli/help.ts";
import { approveCommand, revokeCommand } from "./cli/access.ts";
import { checkCommand, listCommand, PLUGIN_CONTEXT } from "./cli/check.ts";
import { draftCommand, releaseCommand } from "./cli/drafts.ts";
import { configCommand, installCommand } from "./cli/install.ts";
import { jobsCommand } from "./cli/jobs.ts";
import { mcpServeCommand, runCommand, runJobCommand } from "./cli/run.ts";
import { refreshCommand, runsCommand } from "./cli/runs.ts";
import { addCommand, offCommand, onCommand, removeCommand, updateCommand } from "./cli/sources.ts";

/** `radar plugin`: on its own, the list. */
const plugin = defineCommand({
  name: "plugin",
  aliases: ["plugins"],
  group: "plugins",
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    if (!a.pos[0]) return runIn(listCommand, c, a);
    throw new UsageError(`radar plugin has no verb ${a.pos[0]} (radar help plugin)`);
  },
});

export const COMMANDS: Command[] = [
  plugin,
  listCommand,
  checkCommand,
  addCommand,
  installCommand,
  approveCommand,
  revokeCommand,
  configCommand,
  runCommand,
  updateCommand,
  removeCommand,
  onCommand,
  offCommand,
  jobsCommand,
  draftCommand,
  releaseCommand,
  mcpServeCommand,
  runJobCommand,
  runsCommand,
  refreshCommand,
].map((c) => ({ ...c, group: "plugins" }));

export const HELP: Section = {
  id: "plugins",
  title: "plugins (Claude Code's plugin format: skills, roles, MCP servers and commands, with what each needs; ~/.radar/plugins/)",
  after: "memory",
  entries: [],
};
