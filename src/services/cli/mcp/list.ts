// `radar mcp [list]`: the MCP servers you connected, and whether each works.

import { defineCommand } from "../../../cli/command.ts";
import { out } from "../../../cli/output.ts";
import { authOf, customService } from "../../custom.ts";
import { radarSignedIn } from "../../mcp-oauth.ts";
import { checkService, optionOf } from "../../service.ts";
import { MCP_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "mcp list",
  help: "radar mcp                        the MCP servers you connected, and whether each works",
  context: MCP_CONTEXT,
  run: async (c) => {
    const list = c.cfg.mcpServers;
    if (!list.length)
      return out(`No MCP servers connected. Add one: radar mcp add notion, or radar mcp add <name> --url <https://…/mcp> [--secret NAME]`);
    const sc = { db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: c.actor };
    const lines: string[] = [];
    for (const m of list) {
      const s = customService(m);
      const row = await checkService(sc, s);
      const state =
        row.status === "connected"
          ? `works${row.account ? ` (${row.account})` : ""}`
          : row.status === "error"
            ? `not working: ${row.last_error}`
            : `not connected: ${s.connect}`;
      lines.push(`${m.name.padEnd(10)} ${m.url ?? (m.command as string[]).join(" ")}`);
      lines.push(
        `           signs in: ${authOf(m) === "header" ? `${m.secret} from the vault` : authOf(m) === "oauth" ? (radarSignedIn(c.db, m.name) ? "OAuth, Radar's sign-in" : `OAuth, not signed in yet (radar mcp login ${m.name}: once, for every harness)`) : authOf(m)}; for ${(m.roles ?? ["lead"]).join(", ")}; agents may: ${optionOf(c.db, s, "access")}; ${state}`,
      );
    }
    return out(lines.join("\n"));
  },
});
