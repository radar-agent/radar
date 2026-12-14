// `radar mcp-proxy <server>`: a hosted MCP server, relayed over stdio with its sign-in added on every request
// (src/services/mcp-proxy.ts). A harness that can't fetch a header itself starts this instead. Agents can't run it
// (the policy engine refuses), so the credential reaches the hosted server and never the conversation.
import { UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { isHosted } from "../../harness/mcp.ts";
import { serviceByMcp } from "../index.ts";
import { radarSignedIn } from "../mcp-oauth.ts";
import { runProxy } from "../mcp-proxy.ts";

export default defineCommand({
  name: "mcp-proxy",
  hidden: true,
  context: { proc: "mcp-proxy", console: "off" },
  run: async (c, a) => {
    const name = a.pos[0] ?? "";
    const mcp = serviceByMcp(name, c.cfg)?.mcp;
    const spec = mcp?.server(c.db);
    if (!mcp || !spec || !isHosted(spec)) throw new UsageError("radar mcp-proxy <a hosted MCP server from radar mcp list>");
    const sign = spec.auth === "header" || spec.auth === "radar" ? mcp.authHeader : undefined;
    const header = (retry: boolean) => sign?.(c, { retry }) ?? {};
    await runProxy({
      url: spec.url,
      header,
      name,
      // Radar's sign-in, made after this session started (radar mcp login), is in the services table.
      signedIn: () => spec.auth !== "radar" || radarSignedIn(c.db, name),
      input: process.stdin,
      output: process.stdout,
      warn: (m) => process.stderr.write(`${name}: ${m}\n`),
    });
    return 0;
  },
});
