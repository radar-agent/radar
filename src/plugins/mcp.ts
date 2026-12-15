// A plugin's MCP servers (`.mcp.json`) as Radar's: a role that uses the plugin gets them on every harness, named
// `plugin_<plugin>_<server>` as Claude Code names them. A local server starts through `radar plugin mcp-serve`, which
// fills `${…}` from the plugin's folders and settings and starts it in the plugin's environment, so a sensitive
// setting reaches that process alone, never a harness's config or an argument. A hosted one is reached at its URL; one
// that needs a header from a setting isn't given (`check` says so).
import type { McpRun, McpServerSpec } from "../harness/mcp.ts";
import type { Home } from "../lib/home.ts";
import { BIN } from "../lib/self.ts";
import { loadRole } from "../roles/roles.ts";
import { listPlugins, type Plugin, type PluginServer } from "./plugins.ts";
import { serverProblem } from "./requirements.ts";

const isLocal = (s: PluginServer) => typeof s.def.command === "string";
const url = (s: PluginServer) => (typeof s.def.url === "string" ? s.def.url : null);

/** The plugins a role uses: the ones it names, and the ones whose skills it names. */
export function pluginsOf(home: Home, role: string): Plugin[] {
  let r: { plugins: string[]; skills: string[] };
  try {
    r = loadRole(home, role);
  } catch {
    return [];
  }
  const names = new Set([...r.plugins, ...r.skills.filter((s) => s.includes(":")).map((s) => s.slice(0, s.indexOf(":")))]);
  return listPlugins(home).filter((p) => names.has(p.name));
}

/** The MCP servers a role gets from its plugins. */
export function pluginServers(c: McpRun, role: string): Record<string, McpServerSpec> {
  if (!c.home) return {};
  const out: Record<string, McpServerSpec> = {};
  for (const p of pluginsOf(c.home, role))
    for (const s of p.servers) {
      if (serverProblem(s)) continue;
      out[s.name] = isLocal(s)
        ? { command: [process.execPath, BIN, "plugin", "mcp-serve", p.name, s.local], secret: false }
        : { url: url(s) as string, auth: "none" };
    }
  return out;
}
