// `radar mcp logout <name>`: removes Radar's sign-in to an OAuth MCP server; agents sign in in the harness again.

import { UsageError } from "../../../cli/args.ts";
import { defineCommand } from "../../../cli/command.ts";
import { out } from "../../../cli/output.ts";
import { customService, mcpDef } from "../../custom.ts";
import { logout } from "../../mcp-oauth.ts";
import { MCP_CONTEXT, mcpName } from "./shared.ts";

export default defineCommand({
  name: "mcp logout",
  help: "radar mcp logout <name>",
  context: MCP_CONTEXT,
  run: (c, a) => {
    const id = mcpName(a.pos[0]);
    const m = mcpDef(c.cfg, id);
    if (!m) throw new UsageError(`no MCP server ${id} (radar mcp list)`);
    const had = logout({ home: c.home, db: c.db }, c.actor, customService(m));
    return out(
      had ? `Radar signed out of ${id}; agents started from now on sign in in their harness.` : `Radar wasn't signed in to ${id}.`,
    );
  },
});
