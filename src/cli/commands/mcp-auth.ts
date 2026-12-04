// `radar mcp-auth linear|<server>`: Claude Code's headersHelper for a service's MCP server: the auth header as JSON on
// stdout. Agents can't run it (the policy engine refuses), so the credential reaches Claude Code's connection and never
// the conversation.
import { mcpAuthHeader, mcpDef } from "../../services/custom.ts";
import { linearAuthHeader } from "../../services/linear.ts";
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "mcp-auth",
  hidden: true,
  context: { proc: "mcp-auth", console: "off" },
  run: (c, a) => {
    if (a.pos[0] === "linear") {
      process.stdout.write(JSON.stringify(linearAuthHeader(c)));
      return 0;
    }
    const def = mcpDef(c.cfg, a.pos[0] ?? "");
    if (!def) throw new UsageError(`radar mcp-auth linear|<an MCP server from radar mcp list>`);
    process.stdout.write(JSON.stringify(mcpAuthHeader(c, def)));
    return 0;
  },
});
