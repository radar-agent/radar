// `radar mcp tools <server>` and `radar mcp call <server> <tool> [key=value …]`: a connected MCP server's tools, from a
// script or a terminal, signed in as Radar signs agents in (src/services/mcp-client.ts). Who may: the person, any; an
// agent, a server its role is given (changes as the lead only); a plugin's command, what the person approved for it.
import { readFileSync } from "node:fs";
import { bool, flag, need, UsageError } from "../../../cli/args.ts";
import { defineCommand } from "../../../cli/command.ts";
import { out } from "../../../cli/output.ts";
import { event } from "../../../data/db.ts";
import { serviceByMcp } from "../../index.ts";
import { type McpResult, mcpCall, mcpTools } from "../../mcp-client.ts";
import { mcpAccess, pluginRefused } from "../../script-use.ts";
import type { Service, ServiceCtx } from "../../service.ts";
import { asUsage, serviceCtx } from "../actions.ts";
import { MCP_CONTEXT } from "./shared.ts";

/** The server's service, and whether `c` may change things with it; refuses one `c` may not use at all. */
function allowed(c: ServiceCtx, name: string): { s: Service; mayWrite: boolean } {
  const s = serviceByMcp(name, c.cfg);
  if (!s?.mcp) throw new UsageError(`no MCP server ${name} (radar mcp list)`);
  const access = mcpAccess(c, s);
  if (!access)
    throw new UsageError(
      pluginRefused(s, "read") ?? `${name} isn't given to your role (${c.role}): ask your lead (today, Radar) for what you need from it`,
    );
  return { s, mayWrite: access === "write" };
}

/** A key=value argument: the value as JSON when it reads as JSON (numbers, true, lists), else as text. `--args -`
 *  reads the JSON object from stdin. */
function argsOf(words: string[], raw: string | undefined): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  if (raw) {
    try {
      Object.assign(args, JSON.parse(raw === "-" ? readFileSync(0, "utf8") : raw));
    } catch {
      throw new UsageError('--args is a JSON object: --args \'{"team": "ENG"}\'');
    }
  }
  for (const w of words) {
    const i = w.indexOf("=");
    if (i < 1) throw new UsageError(`${w}: arguments are key=value (or --args '{…}')`);
    const v = w.slice(i + 1);
    try {
      args[w.slice(0, i)] = JSON.parse(v);
    } catch {
      args[w.slice(0, i)] = v;
    }
  }
  return args;
}

/** What a result says, for a script: its structured content, else each text part as JSON where it is JSON. */
export function resultData(r: McpResult): unknown {
  if (r.structuredContent !== undefined) return r.structuredContent;
  const parts = (r.content ?? []).map((p) => {
    if (p.type !== "text" || p.text === undefined) return p;
    try {
      return JSON.parse(p.text);
    } catch {
      return p.text;
    }
  });
  return parts.length === 1 ? parts[0] : parts;
}

export const mcpToolsCommand = defineCommand({
  name: "mcp tools",
  help: "radar mcp tools <server> [--json]      a connected MCP server's tools, and which only read",
  flags: ["json"],
  context: MCP_CONTEXT,
  run: (c, a) =>
    asUsage(async () => {
      const sc = serviceCtx(c);
      const name = need(a.pos[0], "a server (radar mcp list)");
      allowed(sc, name);
      const tools = await mcpTools(sc, name);
      if (bool(a, "json")) return out(JSON.stringify(tools, null, 2));
      const w = Math.max(...tools.map((t) => t.name.length), 4);
      return out(
        tools
          .map(
            (t) => `${t.name.padEnd(w)}  ${t.reads ? "reads  " : "changes"}  ${(t.description ?? "").split("\n")[0]?.slice(0, 110) ?? ""}`,
          )
          .join("\n"),
      );
    }),
});

export const mcpCallCommand = defineCommand({
  name: "mcp call",
  help: "radar mcp call <server> <tool> [key=value …] [--args '{…}'|-] [--json]   call one of its tools, signed in as Radar (--args - reads the arguments from stdin); --json prints what it returned as data",
  flags: ["args", "json"],
  context: MCP_CONTEXT,
  run: (c, a) =>
    asUsage(async () => {
      const sc = serviceCtx(c);
      const name = need(a.pos[0], "a server (radar mcp list)");
      const tool = need(a.pos[1], `one of its tools (radar mcp tools ${name})`);
      const { s, mayWrite } = allowed(sc, name);
      const r = await mcpCall(sc, name, tool, argsOf(a.pos.slice(2), flag(a, "args")), mayWrite);
      if (!s.mcp?.reads?.(tool))
        event(c.db, c.actor, "service_call", process.env.RADAR_TICKET ?? null, { service: s.id, action: tool, via: "mcp call" });
      const text = (r.content ?? []).map((p) => p.text ?? `[${p.type}]`).join("\n");
      if (r.isError) throw new UsageError(`${name} ${tool}: ${text || "failed"}`);
      return out(bool(a, "json") ? JSON.stringify(resultData(r), null, 2) : text);
    }),
});
