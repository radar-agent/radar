// Who may use a service from a script or a command (`radar <service> <verb>`, `radar mcp call`). A plugin's command
// runs with RADAR_PLUGIN and RADAR_PLUGIN_SERVICES (`linear:read,intercom:read`) from `radar plugin run`: the access
// the person approved for that plugin (src/plugins/scopes.ts). Inside one, that approval decides, whichever role runs
// it: the plugin may use what was approved and nothing else. Agents can't set these themselves (the policy refuses
// it, as it does RADAR_ROLE). It isn't a sandbox: a plugin's code runs as whoever runs it.
import { optionOf, roleGrants, type Service, type ServiceCtx } from "./service.ts";

export type Access = "read" | "write";

/** The plugin a command runs for, and the services it says it uses; null outside a plugin's command. */
export function pluginUse(env: NodeJS.ProcessEnv = process.env): { plugin: string; services: Map<string, Access> } | null {
  const plugin = env.RADAR_PLUGIN;
  if (!plugin) return null;
  const services = new Map<string, Access>();
  for (const part of (env.RADAR_PLUGIN_SERVICES ?? "").split(",")) {
    const [id, access] = part.split(":");
    if (id) services.set(id, access === "write" ? "write" : "read");
  }
  return { plugin, services };
}

/** Why a plugin's command may not use `s` for `access`, or null (also outside a plugin's command). */
export function pluginRefused(s: Pick<Service, "id" | "name">, access: Access, env: NodeJS.ProcessEnv = process.env): string | null {
  const use = pluginUse(env);
  if (!use) return null;
  const given = use.services.get(s.id);
  if (given === "write" || given === access) return null;
  const ask = `"services": { "${s.id}": "${access}" } in its metadata.radar`;
  return given
    ? `the ${use.plugin} plugin may only read ${s.name}: to change things it asks for ${ask}, and the person approves it (radar plugin approve ${use.plugin})`
    : `the ${use.plugin} plugin hasn't been given ${s.name}: it asks for ${ask}, and the person approves it (radar plugin approve ${use.plugin})`;
}

/** What `c` may do with a service's MCP server: null (nothing), read, or write. In a plugin's command, what the person
 *  approved for the plugin. Otherwise the person may do anything; an agent only with a server its role is given, and
 *  changes only as the lead. Agents change nothing where the person keeps the service read-only. */
export function mcpAccess(c: Pick<ServiceCtx, "db" | "home" | "role">, s: Service, env: NodeJS.ProcessEnv = process.env): Access | null {
  if (!s.mcp) return null;
  const agents = s.options?.some((o) => o.key === "access") ? optionOf(c.db, s, "access") : "write";
  const use = pluginUse(env);
  if (use) {
    const given = use.services.get(s.id);
    return !given ? null : given === "write" && agents !== "read" ? "write" : "read";
  }
  if (!c.role) return "write";
  const given = s.mcp.roles.includes(c.role) || roleGrants(c.home, c.role).mcp.includes(s.mcp.name);
  if (!given) return null;
  return c.role === "lead" && agents !== "read" ? "write" : "read";
}
