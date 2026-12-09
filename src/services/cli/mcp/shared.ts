// What the `radar mcp` verbs share: the server they name (never a built-in service's id).

import { need, UsageError } from "../../../cli/args.ts";
import { BUILT_IN } from "../../index.ts";

export const MCP_CONTEXT = { proc: "mcp", console: "off" } as const;

export function mcpName(raw: string | undefined): string {
  const id = need(raw, "a name for it, like notion");
  if (BUILT_IN.some((s) => s.id === id)) throw new UsageError(`${id} is built in: radar services set ${id} …`);
  return id;
}
