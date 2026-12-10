// MCP servers the person connects (config's mcpServers), each a service: an access switch, its tools given to the roles
// it names, and "read only" enforced by the hook.
//
// How it signs in:
//   - header: a vault secret sent as a header, fetched with `radar mcp-auth <name>` (src/harness/mcp.ts), so it never
//     sits in a config file, an argument or the agent's environment. A local server gets it as an environment variable
//     through `radar mcp-run <name>`, which starts it.
//   - oauth: the agent signs in itself (in Claude Code, /mcp in the lead's tab); Radar holds nothing.
//   - none.
// The policy engine refuses an agent running mcp-auth or mcp-run itself.
import type { Db } from "../data/db.ts";
import type { McpServerSpec } from "../harness/mcp.ts";
import type { Config, McpServerDef } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { readSecret } from "../secrets/vault.ts";
import { oauthHeader, radarSignedIn } from "./mcp-oauth.ts";
import { optionOf, type Service, verbReads } from "./service.ts";

/** Servers Radar knows how to reach, so `radar mcp add notion` needs nothing more. */
export const PRESETS: Record<string, { def: McpServerDef; how: string }> = {
  notion: {
    def: {
      name: "notion",
      url: "https://mcp.notion.com/mcp",
      auth: "oauth",
      doc: "Pages, databases, search and comments in your Notion workspace, through Notion's own MCP server.",
    },
    how: "Signs in with OAuth: radar mcp login notion, once, for every harness. On a Business or Enterprise plan a workspace owner can instead make an MCP token (Notion's developer portal, New MCP token): radar secret set NOTION_MCP_TOKEN, then radar mcp add notion --secret NOTION_MCP_TOKEN.",
  },
};

export const authOf = (m: McpServerDef): "none" | "header" | "oauth" => m.auth ?? (m.secret ? "header" : "none");

/** Whether a tool only reads: the server's own pattern, or a verb like get, list, search or fetch after any
 *  `<name>-`/`<name>_` prefix (notion-search, get_issue, list-pages). */
export function mcpReads(m: Pick<McpServerDef, "name" | "reads">, tool: string): boolean {
  if (m.reads) return new RegExp(m.reads).test(tool);
  return verbReads(tool.replace(new RegExp(`^${m.name}[-_]`, "i"), ""));
}

/** The header a hosted server gets, for `radar mcp-auth <name>`. */
export function mcpAuthHeader(v: { db: Db; home: Home }, m: McpServerDef): Record<string, string> {
  if (authOf(m) !== "header" || !m.secret) throw new Error(`${m.name} doesn't sign in with a secret from the vault`);
  const value = readSecret(v, m.secret, { touch: true }).value;
  if (!value) throw new Error(`${m.secret} isn't in Radar's vault (radar secret set ${m.secret})`);
  return { [m.header ?? "Authorization"]: `${m.prefix ?? (m.header && m.header !== "Authorization" ? "" : "Bearer ")}${value}` };
}

/** The environment a local server starts with, for `radar mcp-run <name>`: its secret, under its vault name. */
export function mcpRunEnv(v: { db: Db; home: Home }, m: McpServerDef): Record<string, string> {
  if (!m.secret) return {};
  const value = readSecret(v, m.secret, { touch: true }).value;
  if (!value) throw new Error(`${m.secret} isn't in Radar's vault (radar secret set ${m.secret})`);
  return { [m.secret]: value };
}

/** The server as Radar gives it to an agent: no credential, only how it signs in. An OAuth server Radar is signed in to
 *  (radar mcp login) signs in with a header from Radar, so no harness asks the person to sign in again. */
export function serverConfig(m: McpServerDef, db?: Db): McpServerSpec {
  if (m.url) return { url: m.url, auth: authOf(m) === "oauth" && db && radarSignedIn(db, m.name) ? "header" : authOf(m) };
  return { command: m.command as string[], secret: Boolean(m.secret) };
}

/** A tiny MCP handshake against a hosted server: its name, or why it refused. */
async function handshake(url: string, headers: Record<string, string>): Promise<{ ok: boolean; status: number; name?: string }> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "radar", version: "0.1" } },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await r.text().catch(() => "");
  const json = text.trim().startsWith("{") ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? "");
  const name = (() => {
    try {
      return (JSON.parse(json) as { result?: { serverInfo?: { name?: string } } }).result?.serverInfo?.name;
    } catch {
      return undefined;
    }
  })();
  return { ok: r.ok, status: r.status, ...(name ? { name } : {}) };
}

export function customService(m: McpServerDef): Service {
  const auth = authOf(m);
  const s: Service = {
    id: m.name,
    name: m.name === "notion" ? "Notion" : m.name,
    doc: m.doc ?? `Tools from the MCP server at ${m.url ?? (m.command as string[]).join(" ")}.`,
    secrets: auth === "header" || (m.command && m.secret) ? [m.secret as string] : [],
    connected: auth === "oauth" || !m.secret ? () => true : undefined,
    connect:
      PRESETS[m.name]?.how ??
      (m.secret
        ? `radar secret set ${m.secret}`
        : auth === "oauth"
          ? `radar mcp login ${m.name} (or sign in in the agent: /mcp in the lead's tab)`
          : "nothing to set up"),
    options: [
      {
        key: "access",
        label: "Agents may",
        default: "full",
        doc: "Full: every tool the server offers. Read-only: only its tools that read (the policy refuses the rest).",
        choices: [
          { value: "full", label: "Read and change anything" },
          { value: "read", label: "Only read" },
          { value: "off", label: `Not use ${m.name}` },
        ],
      },
    ],
    mcp: {
      name: m.name,
      roles: m.roles ?? ["lead"],
      server: (db) => (optionOf(db, s, "access") === "off" ? null : serverConfig(m, db)),
      reads: (tool) => mcpReads(m, tool),
      ...(auth === "header" ? { authHeader: (v: { db: Db; home: Home }) => mcpAuthHeader(v, m) } : {}),
      ...(auth === "oauth"
        ? { authHeader: (v: { db: Db; home: Home }, o?: { retry?: boolean }) => oauthHeader(v, s, { force: o?.retry }) }
        : {}),
    },
    async check(c) {
      if (!m.url) return { ok: true, account: `runs \`${(m.command as string[]).join(" ")}\` on this machine` };
      if (auth === "oauth" && radarSignedIn(c.db, m.name)) {
        const r = await handshake(m.url, await oauthHeader(c, s)).catch((e: Error) => ({ ok: false, status: 0, why: e.message }));
        if (r.ok) return { ok: true, account: `${"name" in r && r.name ? r.name : m.url}, signed in by Radar` };
        return { ok: false, why: "why" in r ? r.why : `${m.url} answered ${r.status} (radar mcp login ${m.name})` };
      }
      if (auth === "oauth") {
        const r = await handshake(m.url, {});
        return r.status === 401 || r.ok
          ? { ok: true, account: `reachable; signs in with OAuth in each harness until radar mcp login ${m.name}` }
          : { ok: false, why: `${m.url} answered ${r.status}` };
      }
      const r = await handshake(m.url, auth === "header" ? mcpAuthHeader(c, m) : {});
      if (r.ok) return { ok: true, account: r.name ?? m.url };
      return {
        ok: false,
        why: r.status === 401 || r.status === 403 ? `${m.url} refused the credential (${r.status})` : `${m.url} answered ${r.status}`,
      };
    },
    sources: [],
  };
  return s;
}

/** The person's MCP servers, as services. */
export const customServices = (cfg: Pick<Config, "mcpServers">): Service[] => (cfg.mcpServers ?? []).map(customService);
export const mcpDef = (cfg: Pick<Config, "mcpServers">, name: string) => (cfg.mcpServers ?? []).find((m) => m.name === name) ?? null;
