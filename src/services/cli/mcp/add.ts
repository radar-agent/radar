// `radar mcp add <name> --url <https://…/mcp> | --command "<argv>" [--secret NAME] …`: connect an MCP server (a preset
// like notion needs neither).

import { bool, flag, UsageError } from "../../../cli/args.ts";
import { defineCommand } from "../../../cli/command.ts";
import { out } from "../../../cli/output.ts";
import { type McpServerDef, mcpProblem, patchConfig } from "../../../lib/config.ts";
import { customService, PRESETS } from "../../custom.ts";
import { checkService } from "../../service.ts";
import { MCP_CONTEXT, mcpName } from "./shared.ts";

export default defineCommand({
  name: "mcp add",
  text: { flags: ["doc"] },
  help: [
    "radar mcp add notion             Notion's hosted server (OAuth: /mcp in the lead's tab once; or --secret NAME with an MCP token)",
    'radar mcp add <name> --url <https://…/mcp> [--secret NAME] [--header X-Api-Key] [--prefix "Bearer "] [--oauth]',
    `radar mcp add <name> --command "npx -y some-mcp-server" [--secret NAME]   a local server; the secret is its env var
    [--reads <regex of tools that only read>] [--doc "what it's for"]   (its tools are the lead's; another role's with --roles a,b or radar role set <role> --mcp <name>)`,
  ],
  context: MCP_CONTEXT,
  run: async (c, a) => {
    const id = mcpName(a.pos[0]);
    const others = c.cfg.mcpServers.filter((m) => m.name !== id);
    const preset = PRESETS[id]?.def;
    const url = flag(a, "url");
    const command = flag(a, "command");
    if (!preset && !url && !command)
      throw new UsageError(
        `radar mcp add ${id} --url <https://…/mcp> | --command "<argv>"${Object.keys(PRESETS).length ? ` (known without one: ${Object.keys(PRESETS).join(", ")})` : ""}`,
      );
    const secret = flag(a, "secret");
    const def: McpServerDef = {
      ...(url || command ? { name: id } : preset),
      name: id,
      ...(url ? { url } : {}),
      ...(command ? { command: command.trim().split(/\s+/) } : {}),
      ...(secret ? { secret, auth: "header" as const } : {}),
      ...(bool(a, "oauth") ? { auth: "oauth" as const } : {}),
      ...(flag(a, "header") ? { header: flag(a, "header") as string } : {}),
      ...(flag(a, "prefix") !== undefined ? { prefix: flag(a, "prefix") as string } : {}),
      ...(flag(a, "roles")
        ? {
            roles: (flag(a, "roles") as string)
              .split(",")
              .map((r) => r.trim())
              .filter(Boolean),
          }
        : {}),
      ...(flag(a, "reads") ? { reads: flag(a, "reads") as string } : {}),
      ...(flag(a, "doc") ? { doc: flag(a, "doc") as string } : {}),
    };
    const why = mcpProblem(def);
    if (why) throw new UsageError(why);
    patchConfig(c.home, { mcpServers: [...others, def] });
    const s = customService(def);
    const row = await checkService({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: c.actor }, s);
    const state =
      row.status === "connected"
        ? `It works${row.account ? `: ${row.account}` : ""}.`
        : row.status === "error"
          ? `It doesn't work yet: ${row.last_error}`
          : `To finish: ${s.connect}`;
    return out(
      [
        `${id}: ${def.url ?? (def.command as string[]).join(" ")}, for ${(def.roles ?? ["lead"]).join(", ")}. ${state}`,
        def.secret ? `The secret is read from the vault (${def.secret}) each time it connects, never written into a config.` : "",
        !secret && PRESETS[id] ? PRESETS[id].how : "",
        "Agents started from now on get its tools (restart the lead to give it them now). What it changes is recorded (radar events); radar services set " +
          id +
          " --access read limits it to reading.",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  },
});
