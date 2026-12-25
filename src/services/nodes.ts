// MCP servers' tools as node types for workflows (docs/plans/workflow-language.md, "MCP tool nodes"), offered through
// NODE_SOURCES: `mcp/<server>/<tool>@1` for each tool of each MCP server Radar has listed, read from the list it keeps
// (`radar mcp tools` writes it, and the conductor reads each connected server's again daily). A node calls the tool as
// `radar mcp call` does, run detached as the workflow run's author, so who may use which server and which tools change
// things is decided exactly as it is for that author's own call. Its params are the tool's arguments, checked against
// the tool's schema on save; an `args` input computed in the run is laid over them.

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TSchema } from "typebox";
import { Value } from "typebox/value";
import { loadConfig } from "../lib/config.ts";
import { detachedResult, startDetached, stopDetached } from "../lib/detached.ts";
import type { Home } from "../lib/home.ts";
import { BIN, envAs } from "../lib/self.ts";
import { NODE_API, type NodeType } from "../nodes/types.ts";
import { allServices, serviceByMcp } from "./index.ts";
import { type McpTool, mcpTools, toolsDir } from "./mcp-client.ts";
import { isConnected, type ServiceCtx } from "./service.ts";

const FAILED = "failed";
const NO_PARAMS = { type: "object", properties: {}, additionalProperties: true } as unknown as TSchema;
const PART = /^[a-z0-9][a-z0-9-]*$/;

/** A tool's name as a part of a type id: lowercase, underscores as dashes; null when it can't be one. */
export const partOf = (name: string): string | null => {
  const p = name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/_/g, "-");
  return PART.test(p) ? p : null;
};

const PORT = /^[a-z][a-z0-9_]{0,39}$/;

/** A JSON Schema type as a value type. */
const valueTypeOf = (s: { type?: unknown; items?: { type?: unknown } }): string => {
  const t = Array.isArray(s.type) ? s.type.find((x) => x !== "null") : s.type;
  if (t === "string") return "text";
  if (t === "number" || t === "integer") return "number";
  if (t === "boolean") return "bool";
  if (t === "array") {
    const item = valueTypeOf(s.items ?? {});
    return item === "json" ? "list<json>" : `list<${item}>`;
  }
  return "json";
};

type Props = Record<string, { type?: unknown; description?: string; items?: { type?: unknown } }>;

/** A port for each top-level property of a schema whose name can be one, other than `taken`. */
const portsOf = (schema: unknown, taken: string[]): { name: string; type: string; about: string }[] =>
  Object.entries((schema as { properties?: Props } | undefined)?.properties ?? {})
    .filter(([k]) => PORT.test(k) && !taken.includes(k))
    .map(([k, v]) => ({ name: k, type: valueTypeOf(v), about: (v.description ?? `its ${k}`).slice(0, 200) }));

const schemaOutputs = (tool: McpTool) => portsOf(tool.outputSchema, ["result", "text"]);
const schemaInputs = (tool: McpTool) => portsOf(tool.inputSchema, ["args"]);

function toolNode(server: string, tool: McpTool & { reads: boolean }): NodeType | null {
  const part = partOf(tool.name);
  if (!PART.test(server) || !part) return null;
  const about = (tool.description ?? "").trim();
  return {
    id: `mcp/${server}/${part}`,
    version: 1,
    api: NODE_API,
    kind: "action",
    title: `${server}: ${tool.name}`,
    summary: `${about.split("\n")[0]?.slice(0, 300) || `the ${tool.name} tool of the ${server} MCP server`} (an MCP tool, called as the run's author; it ${tool.reads ? "only reads" : "changes things"})`,
    category: `mcp/${server}`,
    keywords: ["mcp", "tool", server, tool.name],
    use: `Calling ${server}'s ${tool.name} from a workflow, without an agent.`,
    examples: [],
    // Arguments the `args` input computes in the run aren't written here, so none is required on save: the whole
    // schema is checked when the node starts.
    params: { ...((tool.inputSchema as Record<string, unknown> | undefined) ?? NO_PARAMS), required: [] } as unknown as TSchema,
    // Each argument can come from the run on its own input, or several as one `args` object: both laid over params.
    inputs: [{ name: "args", type: "json", about: "arguments computed in the run, laid over the params" }, ...schemaInputs(tool)],
    outputs: [
      { name: "result", type: "json", about: "what the tool returned, as data" },
      { name: "text", type: "text", about: "what it returned, as text" },
      ...schemaOutputs(tool),
    ],
    outcomes: [
      { name: "done", about: "the tool answered" },
      { name: FAILED, about: "the call was refused, failed, or the tool said it failed", error: true },
    ],
    effects: tool.reads ? ["reads"] : ["external"],
    timeout: "10m",
    start(x) {
      const dir = join(x.home.logs, "flows", x.run.id, `${x.node.id}-${x.node.exec}`);
      mkdirSync(dir, { recursive: true });
      const extra = x.inputs.args && typeof x.inputs.args === "object" ? (x.inputs.args as Record<string, unknown>) : {};
      const each = Object.fromEntries(
        schemaInputs(tool).flatMap((p) => (x.inputs[p.name] !== undefined ? [[p.name, x.inputs[p.name]]] : [])),
      );
      const args = { ...x.params, ...extra, ...each };
      const bad = tool.inputSchema ? [...Value.Errors(tool.inputSchema as TSchema, args)][0] : undefined;
      if (bad)
        return {
          outcome: FAILED,
          error: `its arguments don't fit ${server}'s ${tool.name}: ${bad.instancePath || "(top)"} ${bad.message}`,
        };
      writeFileSync(join(dir, "args.json"), JSON.stringify(args));
      const env = { ...envAs(x.actor), RADAR_FLOW_RUN: x.run.id, RADAR_FLOW_NODE: x.node.id };
      const pid = startDetached(dir, [process.execPath, BIN, "mcp", "call", server, tool.name, "--args", "-", "--json"], env, "args.json");
      return { job: { dir, pid } };
    },
    poll(_x, job) {
      const r = detachedResult(String(job.dir), Number(job.pid));
      if (r.state === "running") return null;
      if (r.state === "lost") return { outcome: FAILED, error: "the call stopped without an exit code (Radar or the machine restarted?)" };
      if (r.code !== 0)
        return {
          outcome: FAILED,
          error: r.tail.trim().split("\n").slice(-3).join(" ").slice(0, 500) || `it exited by ${r.code}`,
          handoff: r.tail,
        };
      if (r.tooLong) return { outcome: FAILED, error: r.tooLong, handoff: r.tail };
      let result: unknown = r.out;
      try {
        result = JSON.parse(r.out);
      } catch {}
      const text = typeof result === "string" ? result : JSON.stringify(result);
      const fields = result && typeof result === "object" && !Array.isArray(result) ? (result as Record<string, unknown>) : {};
      const named = Object.fromEntries(schemaOutputs(tool).flatMap((o) => (o.name in fields ? [[o.name, fields[o.name]]] : [])));
      return { outcome: "done", outputs: { result, text, ...named }, handoff: text.slice(0, 4000) };
    },
    cancel: (_x, job) => stopDetached(Number(job.pid)),
  };
}

/** The node types of the tools Radar has listed for each MCP server still set up (`radar mcp list`). Two tools whose
 *  names make the same id offer neither: a workflow couldn't say which it means. */
export function mcpNodeTypes(home: Home): NodeType[] {
  const cfg = loadConfig(home);
  let files: string[];
  try {
    files = readdirSync(toolsDir(home)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const out: NodeType[] = [];
  for (const f of files) {
    const server = f.slice(0, -".json".length);
    if (!serviceByMcp(server, cfg)?.mcp) continue;
    try {
      const tools = JSON.parse(readFileSync(join(toolsDir(home), f), "utf8")) as (McpTool & { reads: boolean })[];
      const nodes = tools.flatMap((t) => toolNode(server, t) ?? []);
      const twice = new Set(nodes.map((n) => n.id).filter((id, i, all) => all.indexOf(id) !== i));
      out.push(...nodes.filter((n) => !twice.has(n.id)));
    } catch {
      /* a list that can't be read offers nothing */
    }
  }
  return out;
}

const DAY_MS = 86_400_000;
/** When the conductor last asked each server for its tools, in this process: a server that can't be reached from a
 *  script (one that signs in through the AI coding tool) is asked once a day, not on every pass. */
const asked = new Map<string, number>();

/** Lists again, once a day, the tools of each connected MCP server whose kept list is missing or a day old. */
export async function refreshTools(c: ServiceCtx, now: number): Promise<void> {
  for (const s of allServices(c.cfg)) {
    const name = s.mcp?.name;
    if (!name || !isConnected(c.db, s) || now - (asked.get(name) ?? 0) < DAY_MS) continue;
    let kept = 0;
    try {
      kept = statSync(join(toolsDir(c.home), `${name}.json`)).mtimeMs;
    } catch {}
    if (now - kept < DAY_MS) continue;
    asked.set(name, now);
    try {
      await mcpTools(c, name);
    } catch (e) {
      c.log.debug("mcp_tools_unlisted", `${name}: ${(e as Error).message}`);
    }
  }
}
