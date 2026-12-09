// MCP servers modules give an agent (src/lib/modules.ts): by role, in the shape the harness adapters take, named by
// server. The attended lead reads them when it starts (src/lead/attended.ts).
import type { Db } from "../data/db.ts";
import type { Config } from "../lib/config.ts";
import { point } from "../lib/modules.ts";

export type McpSource = (c: { db: Db; cfg: Config }, role: string) => Record<string, Record<string, unknown>>;
export const MCP_SOURCES = point<McpSource>("mcp-servers");

/** Every server the role gets, from every source. */
export const mcpFor = (c: { db: Db; cfg: Config }, role: string): Record<string, Record<string, unknown>> =>
  Object.assign({}, ...MCP_SOURCES.list().map((s) => s(c, role)));
