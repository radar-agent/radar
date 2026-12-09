// `radar mcp login <name>`: signs Radar in to an OAuth MCP server, in your browser, once. Every harness then reaches
// the server with Radar's sign-in (Claude Code through mcp-auth, the others through mcp-proxy), so switching harness
// never asks you to sign in again. The person's alone.

import { flag, UsageError } from "../../../cli/args.ts";
import { defineCommand } from "../../../cli/command.ts";
import { out } from "../../../cli/output.ts";
import { authOf, customService, mcpDef } from "../../custom.ts";
import { login } from "../../mcp-oauth.ts";
import { ServiceError } from "../../service.ts";
import { terminalIO } from "../actions.ts";
import { MCP_CONTEXT, mcpName } from "./shared.ts";

export default defineCommand({
  name: "mcp login",
  help: "radar mcp login <name> [--client-id ID]   sign Radar in to an OAuth server once, for every harness",
  flags: ["client-id"],
  context: MCP_CONTEXT,
  run: async (c, a) => {
    const id = mcpName(a.pos[0]);
    const m = mcpDef(c.cfg, id);
    if (!m) throw new UsageError(`no MCP server ${id} (radar mcp list)`);
    if (!m.url || authOf(m) !== "oauth") throw new UsageError(`${id} doesn't sign in with OAuth (radar mcp list says how it does)`);
    const clientId = flag(a, "client-id");
    const clientSecret = clientId ? terminalIO.ask("Client secret (empty if none)", true) || undefined : undefined;
    terminalIO.say(`Opening ${id}'s sign-in in your browser…`);
    try {
      await login(
        { home: c.home, db: c.db },
        c.actor,
        customService(m),
        m.url,
        (url) => {
          terminalIO.say(`If it doesn't open: ${url}`);
          terminalIO.open(url);
        },
        { ...(clientId ? { clientId } : {}), ...(clientSecret ? { clientSecret } : {}) },
      );
    } catch (e) {
      if (e instanceof ServiceError) throw new UsageError(e.message);
      throw e;
    }
    return out(
      `Radar is signed in to ${id}; the tokens are in your vault and Radar renews them. Agents started from now on reach ${id} with this sign-in, whatever harness they run on (restart the lead to give it it now).`,
    );
  },
});
