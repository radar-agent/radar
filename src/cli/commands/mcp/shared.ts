// What the `radar mcp` verbs share: the server they name (never a built-in service's id).
import { BUILT_IN } from "../../../services/index.ts";
import { need, UsageError } from "../../args.ts";

export const MCP_CONTEXT = { proc: "mcp", console: "off" } as const;

export function mcpName(raw: string | undefined): string {
  const id = need(raw, "a name for it, like notion");
  if (BUILT_IN.some((s) => s.id === id)) throw new UsageError(`${id} is built in: radar services set ${id} …`);
  return id;
}
