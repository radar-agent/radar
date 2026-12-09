// `radar mcp-run <server>`: starts a local MCP server you connected with its secret in its environment (from the vault),
// so the secret is never in the agent's config or environment. Agents can't run it (the policy engine refuses).
import { spawn } from "node:child_process";
import { UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { mcpDef, mcpRunEnv } from "../custom.ts";

export default defineCommand({
  name: "mcp-run",
  hidden: true,
  context: { proc: "mcp-run", console: "off" },
  run: async (c, a) => {
    const def = mcpDef(c.cfg, a.pos[0] ?? "");
    if (!def?.command) throw new UsageError("radar mcp-run <a local MCP server from radar mcp list>");
    const [cmd0, ...args] = def.command;
    const child = spawn(cmd0 as string, args, { stdio: "inherit", env: { ...process.env, ...mcpRunEnv(c, def) } });
    // The agent stops the server by stopping this: pass it on.
    for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => child.kill(sig));
    return await new Promise<number>((done) => {
      child.on("error", (e) => {
        process.stderr.write(`${def.name}: ${e.message}\n`);
        done(127);
      });
      child.on("exit", (code, signal) => done(code ?? (signal ? 1 : 0)));
    });
  },
});
