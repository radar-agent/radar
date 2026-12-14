// MCP servers modules give an agent (src/lib/modules.ts), by role and named by server, in one harness-neutral shape:
// what a server is and how it signs in, never how a harness reaches it. Each harness adapter turns them into its own
// config with the helpers below. The attended lead reads them when it starts (src/lead/attended.ts).
//
// Radar owns the MCP layer (docs/plans/services.md, "MCP sign-ins belong to Radar"): a credential never sits in a
// harness's config, an argument or the agent's environment. A hosted server that signs in with a header from the
// vault gets it through `radar mcp-auth <name>`; a local one that needs a secret starts through `radar mcp-run <name>`,
// which puts it in the server's own environment. The policy engine refuses an agent running either itself.
import type { Db } from "../data/db.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { point } from "../lib/modules.ts";
import { BIN, RADAR_CMD } from "../lib/self.ts";

/** A hosted server: its URL, and how it signs in (`header`: a secret from Radar's vault, sent as a header on each
 *  request; `radar`: Radar's OAuth sign-in (`radar mcp login`), always through `radar mcp-proxy`, which waits for the
 *  sign-in when there's none yet and then announces the tools, so signing in never needs a new session; `oauth`: a
 *  sign-in the harness does itself). */
export type McpHosted = { url: string; auth: "none" | "header" | "radar" | "oauth" };
/** A server this machine starts: its command, whether it needs a secret from the vault in its environment, and
 *  variables it's started with (never a secret: a harness's config can be read back). */
export type McpLocal = { command: string[]; secret: boolean; env?: Record<string, string> };
export type McpServerSpec = McpHosted | McpLocal;

export const isHosted = (s: McpServerSpec): s is McpHosted => "url" in s;

/** What a source knows about the run it gives servers to: `home`, and for a worker's run its `ticket` and `epoch`. */
export type McpRun = { db: Db; cfg: Config; home?: Home; ticket?: string | null; epoch?: number | null };
export type McpSource = (c: McpRun, role: string) => Record<string, McpServerSpec>;
export const MCP_SOURCES = point<McpSource>("mcp-servers");

/** Every server the role gets, from every source. */
export const mcpFor = (c: McpRun, role: string): Record<string, McpServerSpec> =>
  Object.assign({}, ...MCP_SOURCES.list().map((s) => s(c, role)));

/** How a harness starts a local server: through `radar mcp-run <name>` when it needs a secret, else its own command. */
export function localLaunch(name: string, s: McpLocal): { command: string; args: string[]; env?: Record<string, string> } {
  const env = s.env && Object.keys(s.env).length ? { env: s.env } : {};
  if (s.secret) return { command: process.execPath, args: [BIN, "mcp-run", name], ...env };
  return { command: s.command[0] as string, args: s.command.slice(1), ...env };
}

/** How a harness starts the proxy for a hosted server (`radar mcp-proxy <name>`): a stdio server that adds the sign-in
 *  to every request, for a harness that can't fetch a header itself. */
export const proxyLaunch = (name: string): { command: string; args: string[] } => ({
  command: process.execPath,
  args: [BIN, "mcp-proxy", name],
});

/** The command that prints a header-signed server's header, for a harness that runs one per connection (Claude Code's
 *  `headersHelper`). */
export const headerHelper = (name: string) => `${RADAR_CMD} mcp-auth ${name}`;

/** A server in Claude Code's `--mcp-config` shape: a header comes from the helper, Radar's sign-in through the proxy,
 *  an OAuth server signs in in the harness, a local one starts as `localLaunch` says. */
export function claudeServer(name: string, s: McpServerSpec): Record<string, unknown> {
  if (!isHosted(s)) return { type: "stdio", ...localLaunch(name, s) };
  if (s.auth === "radar") return { type: "stdio", ...proxyLaunch(name) };
  return { type: "http", url: s.url, ...(s.auth === "header" ? { headersHelper: headerHelper(name) } : {}) };
}

/** Applies `f` to each server, keeping the names; a server `f` can't deliver (null) is left out. */
export function mapServers<T>(
  servers: Record<string, McpServerSpec> | undefined,
  f: (name: string, s: McpServerSpec) => T | null,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [name, s] of Object.entries(servers ?? {})) {
    const v = f(name, s);
    if (v !== null) out[name] = v;
  }
  return out;
}
