// Tools: Radar's commands offered to agents as typed tools through the `radar` MCP server (cli.ts). Every role that
// may run commands in a shell gets it on a harness that takes MCP servers; a call is judged as the command it runs.
// Without this module agents type the same commands in their shell, as they always can, and nothing else changes.
import { MODULE_COMMANDS } from "../cli/command.ts";
import { OPERATING } from "../context/briefing.ts";
import { MCP_SOURCES, type McpServerSpec } from "../harness/mcp.ts";
import type { Module } from "../lib/modules.ts";
import { BIN } from "../lib/self.ts";
import { CALL_AS } from "../policy/policy.ts";
import { loadRole } from "../roles/roles.ts";
import { asShell, SERVER, toolsCall, toolsList, toolsServe } from "./cli.ts";

export default {
  id: "tools",
  doc: "Radar's most-used commands as typed tools for agents (mcp__radar__*), checked before they run; the shell still works",
  register() {
    for (const c of [toolsServe, toolsCall, toolsList]) MODULE_COMMANDS.add(c);
    CALL_AS.add(asShell);
    MCP_SOURCES.add((c, role): Record<string, McpServerSpec> => {
      // A tool runs a command, so only a role that may run commands has them; its home is where they run.
      if (!c.home || !loadRole(c.home, role).tools.includes("bash")) return {};
      return {
        [SERVER]: {
          command: [process.execPath, BIN, "tools", "serve"],
          secret: false,
          env: {
            RADAR_HOME: c.home.root,
            RADAR_ROLE: role,
            ...(c.ticket ? { RADAR_TICKET: c.ticket } : {}),
            ...(c.epoch ? { RADAR_EPOCH: String(c.epoch) } : {}),
          },
        },
      };
    });
    OPERATING.add(
      "**Radar's commands as tools.** The commands you use most are also tools, `mcp__radar__<command>` (`pr show` is `pr_show`): the same command, its arguments checked before it runs, under the same rules. Use whichever is quicker; the shell works for everything, including what has no tool.",
    );
  },
} satisfies Module;
