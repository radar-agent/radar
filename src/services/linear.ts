// Linear, through Linear's own hosted MCP server (https://linear.app/docs/mcp): everything the person can do in Linear,
// with the tools Linear maintains, instead of a client Radar would have to keep up. The lead gets it; workers don't.
//
// The credential stays Radar's: the server accepts a Linear API key as a bearer token, and Claude Code fetches that
// header by running `radar mcp-auth linear` (its headersHelper) when it connects. The key never sits in a config file,
// an argument or the agent's environment, and the policy engine refuses an agent running that command itself.
// Every change the lead makes through it is an event (the hook sees every MCP call), so `radar events` shows what
// Radar did in Linear and when.
import type { Db } from "../data/db.ts";
import { RADAR_CMD } from "../lib/self.ts";
import { readSecret } from "../secrets/vault.ts";
import { optionOf, type Service } from "./service.ts";

export const LINEAR_KEY = "LINEAR_API_KEY";
const MCP_URL = "https://mcp.linear.app/mcp";

/** A Linear MCP tool that only reads (get_issue, list_teams, search_documentation …); anything else changes Linear. */
export const linearReads = (tool: string) => /^(get|list|search|find|read|fetch|extract)_/i.test(tool);

export const linearService: Service = {
  id: "linear",
  name: "Linear",
  doc: "Issues, projects, cycles, comments and documents, through Linear's own MCP server. The lead can do anything you can in Linear; each change it makes is recorded.",
  secrets: [LINEAR_KEY],
  connect: `create a personal API key at linear.app/settings/account/security (with write access for changes), then radar secret set ${LINEAR_KEY}`,
  options: [
    {
      key: "access",
      label: "The lead may",
      default: "full",
      doc: "Full: read and change anything you could. Read-only: Linear's read-only server, which only exposes reading tools.",
      choices: [
        { value: "full", label: "Read and change anything" },
        { value: "read", label: "Only read" },
        { value: "off", label: "Not use Linear" },
      ],
    },
  ],
  mcp: {
    name: "linear",
    roles: ["lead"],
    server(db) {
      const access = optionOf(db, linearService, "access");
      if (access === "off") return null;
      return { type: "http", url: access === "read" ? `${MCP_URL}/readonly` : MCP_URL, headersHelper: `${RADAR_CMD} mcp-auth linear` };
    },
  },
  async check(c) {
    const key = readSecret(c, LINEAR_KEY).value;
    if (!key) return { ok: false, why: `${LINEAR_KEY} isn't readable from the vault` };
    const r = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: key },
      body: JSON.stringify({ query: "{ viewer { name } organization { name } }" }),
    });
    const j = (await r.json().catch(() => ({}))) as {
      data?: { viewer?: { name?: string }; organization?: { name?: string } };
      errors?: { message: string }[];
    };
    if (!r.ok || !j.data?.viewer) return { ok: false, why: `Linear said: ${j.errors?.[0]?.message ?? r.status}` };
    return { ok: true, account: [j.data.viewer.name, j.data.organization?.name].filter(Boolean).join(", ") };
  },
  sources: [],
};

/** The header Claude Code sends to Linear's MCP server, for `radar mcp-auth linear`. */
export function linearAuthHeader(v: { db: Db; home: import("../lib/home.ts").Home }): Record<string, string> {
  const key = readSecret(v, LINEAR_KEY, { touch: true }).value;
  if (!key) throw new Error(`${LINEAR_KEY} isn't in Radar's vault (radar secret set ${LINEAR_KEY})`);
  return { Authorization: `Bearer ${key}` };
}
