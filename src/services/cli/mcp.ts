// `radar mcp`: connecting any MCP server, by its URL or its command, without a change to Radar (src/services/custom.ts).
// On its own it lists them; its verbs are in mcp/.
import { UsageError } from "../../cli/args.ts";
import { defineCommand, runIn } from "../../cli/command.ts";
import list from "./mcp/list.ts";
import { MCP_CONTEXT, mcpName } from "./mcp/shared.ts";

export default defineCommand({
  name: "mcp",
  context: MCP_CONTEXT,
  run: (c, a) => {
    if (!a.pos[0]) return runIn(list, c, a);
    mcpName(a.pos[1]);
    throw new UsageError("", "services");
  },
});
