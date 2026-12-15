// What an agent asked a role to be given that only the person grants (src/roles/edit.ts: `pending`) goes to the
// person as one ask; yes applies it as theirs (answerAsk, `role-grant:` context), no leaves the role as it is.
import type { Actor, Db } from "../data/db.ts";
import { type Ask, createAsk } from "../inbox/asks.ts";
import type { Home } from "../lib/home.ts";
import { grantRef, type RolePatch } from "./edit.ts";
import { loadRole } from "./roles.ts";

/** What the change adds, in words: "use bash and write; change files (read-only off); use linear's tools". */
export function grantWords(home: Home, role: string, p: RolePatch): string[] {
  let cur: { tools: string[]; mcp: string[]; services: string[]; plugins: string[] } = { tools: [], mcp: [], services: [], plugins: [] };
  try {
    cur = loadRole(home, role);
  } catch {}
  const added = (now: string[], next?: string[]) => (next ?? []).filter((x) => !now.includes(x));
  const and = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
  const out: string[] = [];
  if (p.tools) out.push(`use ${and(added(cur.tools, p.tools))}`);
  if (p.read_only === false) out.push("change files (read-only off)");
  if (p.commits === true) out.push("commit its work");
  if (p.mcp) out.push(`use ${and(added(cur.mcp, p.mcp))}'s tools (MCP)`);
  if (p.services) out.push(`read from ${and(added(cur.services, p.services))}`);
  if (p.plugins) out.push(`use the ${and(added(cur.plugins, p.plugins))} plugin's skills, tools and commands`);
  return out;
}

/** Files the ask for the person: may `role` have what an agent asked for it? */
export function askGrant(db: Db, home: Home, actor: Actor, role: string, pending: RolePatch, why?: string): Ask {
  return createAsk(db, actor, {
    question: `Let the ${role} role ${grantWords(home, role, pending).join("; ")}?`,
    why: why?.trim() || "What a role may do is yours to grant.",
    options: [{ choice: "Yes, give it that" }, { choice: "No, leave it as it is" }],
    context: [grantRef(role, pending)],
    for: "person",
  });
}
