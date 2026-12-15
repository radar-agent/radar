// Who may use a service from a script or a command (`radar <service> <verb>`, `radar mcp call`), beyond the role rules
// in actions.ts. A plugin's command runs with RADAR_PLUGIN and RADAR_PLUGIN_SERVICES (`linear:read,intercom:read`)
// from `radar plugin run`: it may use only the services its manifest names, at the access named. That holds a plugin to
// what it says it does; it isn't a sandbox (a plugin's code runs as whoever runs it).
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

/** Why a plugin's command may not use `s` for `access`, or null. */
export function pluginRefused(s: Pick<Service, "id" | "name">, access: Access, env: NodeJS.ProcessEnv = process.env): string | null {
  const use = pluginUse(env);
  if (!use) return null;
  const said = use.services.get(s.id);
  if (!said)
    return `the ${use.plugin} plugin doesn't say it uses ${s.name}: add "services": { "${s.id}": "${access}" } to its metadata.radar`;
  if (access === "write" && said === "read")
    return `the ${use.plugin} plugin says it only reads ${s.name}: "services": { "${s.id}": "write" } in its metadata.radar lets it change things`;
  return null;
}

/** What `c` may do with a service's MCP server: null (nothing), read, or write. The person may do anything; an agent
 *  only with a server its role is given, and changes only as the lead, where the person lets agents change it. */
export function mcpAccess(c: Pick<ServiceCtx, "db" | "home" | "role">, s: Service): Access | null {
  if (!s.mcp) return null;
  if (!c.role) return "write";
  const given = s.mcp.roles.includes(c.role) || roleGrants(c.home, c.role).mcp.includes(s.mcp.name);
  if (!given) return null;
  const agents = s.options?.some((o) => o.key === "access") ? optionOf(c.db, s, "access") : "write";
  return c.role === "lead" && agents !== "read" ? "write" : "read";
}
