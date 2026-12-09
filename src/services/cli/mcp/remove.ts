// `radar mcp remove <name>`: agents started from now on don't get its tools.

import { UsageError } from "../../../cli/args.ts";
import { defineCommand } from "../../../cli/command.ts";
import { out } from "../../../cli/output.ts";
import { patchConfig } from "../../../lib/config.ts";
import { mcpDef } from "../../custom.ts";
import { MCP_CONTEXT, mcpName } from "./shared.ts";

export default defineCommand({
  name: "mcp remove",
  help: "radar mcp remove <name>",
  context: MCP_CONTEXT,
  run: (c, a) => {
    const id = mcpName(a.pos[0]);
    const list = c.cfg.mcpServers;
    const others = list.filter((m) => m.name !== id);
    if (others.length === list.length) throw new UsageError(`no MCP server ${id} (radar mcp list)`);
    patchConfig(c.home, { mcpServers: others });
    return out(
      `removed ${id}: agents started from now on don't get its tools${mcpDef(c.cfg, id)?.secret ? ` (its secret stays in the vault: radar secret rm ${mcpDef(c.cfg, id)?.secret})` : ""}`,
    );
  },
});
