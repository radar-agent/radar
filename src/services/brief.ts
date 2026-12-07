// What the lead is told about the services that are connected, in its briefing: each one's brief, the commands it may
// run and the MCP tools it has. A service that isn't connected isn't mentioned.
import type { Db } from "../data/db.ts";
import { actionRefused } from "./actions.ts";
import { grantOf, isConnected, type Service, serviceRow } from "./service.ts";

const lines = (help: string | string[]) => (typeof help === "string" ? [help] : help);
const GRANT_NOTE: Record<"auto" | "ask", string> = {
  auto: "goes at once",
  ask: "waits for the person's OK in their inbox; you hear what came of it",
};

/** A help line as Markdown: its command in code, then what it does. */
const entry = (h: string) => {
  const [cmd, what] = h.trim().split(/\s{2,}(.*)/s);
  return `  - \`${cmd}\`${what ? ` ${what.trim()}` : ""}`;
};

/** The briefing's section on connected services for `role`, as Markdown lines; empty when none is connected. */
export function servicesBrief(db: Db, all: Service[], role = "lead"): string[] {
  const out: string[] = [];
  for (const s of all) {
    if (!isConnected(db, s)) continue;
    const row = serviceRow(db, s.id);
    const as = row?.status === "connected" && row.account ? ` (connected as ${row.account})` : "";
    out.push(`- **${s.name}**${as}: ${s.brief ?? s.doc}`);
    for (const act of s.actions ?? []) {
      if (actionRefused(s, act, role)) continue;
      const grant = act.send ? grantOf(db, s, act.verb) : null;
      if (grant === "never") continue;
      const hs = lines(act.help).map(entry);
      if (grant && hs.length) hs[hs.length - 1] += ` (${GRANT_NOTE[grant]})`;
      out.push(...hs);
    }
    const server = s.mcp?.roles.includes(role) ? s.mcp.server(db) : null;
    if (s.mcp && server) out.push(`  - its MCP tools: \`mcp__${s.mcp.name}__*\``);
  }
  return out.length ? ["", "## Connected services", "What you can reach beyond the code, and how. Nothing else is connected.", ...out] : [];
}
