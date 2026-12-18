// What `radar role new` and `radar role set` share: their flags as a change to a role (src/roles/edit.ts), and what
// follows a change: its models, and the person's ask for what only they grant (src/roles/grant.ts).
import type { Tool } from "../../../harness/harness.ts";
import { setRoleRoutes } from "../../../harness/models-view.ts";
import type { RolePatch, RoleResult } from "../../../roles/edit.ts";
import { askGrant } from "../../../roles/grant.ts";
import type { RoleKind } from "../../../roles/roles.ts";
import { type Args, bool, flag, flags, UsageError } from "../../args.ts";
import type { Ctx } from "../../context.ts";

export const ROLE_CONTEXT = { proc: "cli", console: "info" } as const;

export function patchOf(a: Args): RolePatch {
  const p: RolePatch = {};
  if (a.flags.has("description")) p.description = flag(a, "description") ?? "";
  if (a.flags.has("use-for"))
    throw new UsageError("--use-for is now part of --description: one text saying what the role is for, what it's best at and its limits");
  if (a.flags.has("prompt")) p.prompt = flag(a, "prompt") ?? "";
  if (a.flags.has("script")) p.script = (flag(a, "script") ?? "").replace(/\\n/g, "\n");
  if (a.flags.has("exits")) p.exits = flag(a, "exits") ?? "";
  if (a.flags.has("kind")) p.kind = flag(a, "kind") as RoleKind;
  if (a.flags.has("tier")) p.tier = flag(a, "tier") as "frontier" | "small";
  if (a.flags.has("skills")) p.skills = flags(a, "skills");
  if (a.flags.has("domains")) p.domains = flags(a, "domains");
  if (a.flags.has("tools")) p.tools = flags(a, "tools") as Tool[];
  if (a.flags.has("read-only")) p.read_only = bool(a, "read-only");
  if (a.flags.has("commits")) p.commits = bool(a, "commits");
  if (a.flags.has("mcp")) p.mcp = flags(a, "mcp");
  if (a.flags.has("services")) p.services = flags(a, "services");
  if (a.flags.has("plugins")) p.plugins = flags(a, "plugins");
  if (a.flags.has("budget")) {
    const n = Number(flag(a, "budget"));
    if (!Number.isInteger(n)) throw new UsageError("--budget is a whole number of tokens");
    p.budget = n;
  }
  return p;
}

/** The lines after a change: its models set (`--models`), and the person asked for what an agent can't grant. */
export function afterChange(c: Ctx, a: Args, r: RoleResult): string[] {
  const lines: string[] = [];
  const models = a.flags.has("models")
    ? flags(a, "models")
        .flatMap((m) => m.split(/\s+/))
        .filter(Boolean)
    : [];
  if (models.length) lines.push(`Models: ${setRoleRoutes(c, r.name, models)[r.name]?.join(" → ")}`);
  if (r.granted)
    lines.push("What widens it applied too: the person's autonomy ceiling is drive, so you grant it. Tell them what you gave it and why.");
  if (r.pending) {
    const ask = askGrant(c.db, c.home, c.actor, r.name, r.pending, flag(a, "why"));
    lines.push(
      `Asked the person (${ask.id}): ${ask.question} It changes when they say yes; until then it keeps what it has. (With General's ceiling at 4 you'd grant it yourself: radar autonomy.)`,
    );
  }
  return lines;
}
