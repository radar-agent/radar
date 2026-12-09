// `radar mcp-auth <server>`: the auth header of a service's `header` MCP server, as JSON on stdout (Claude Code runs it
// as its headersHelper).
// Agents can't run it (the policy engine refuses), so the credential reaches Claude Code's connection and never the
// conversation.

import { UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { serviceByMcp } from "../index.ts";

export default defineCommand({
  name: "mcp-auth",
  hidden: true,
  context: { proc: "mcp-auth", console: "off" },
  run: async (c, a) => {
    const header = serviceByMcp(a.pos[0] ?? "", c.cfg)?.mcp?.authHeader;
    if (!header) throw new UsageError("radar mcp-auth <an MCP server that signs in with a secret from Radar's vault>");
    process.stdout.write(JSON.stringify(await header(c)));
    return 0;
  },
});
