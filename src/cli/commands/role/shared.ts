// What `radar role new` and `radar role set` share: their flags as a change to a role (src/roles/edit.ts).
import type { Tool } from "../../../harness/harness.ts";
import type { RolePatch } from "../../../roles/edit.ts";
import type { RoleKind } from "../../../roles/roles.ts";
import { type Args, bool, flag, flags, UsageError } from "../../args.ts";

export const ROLE_CONTEXT = { proc: "cli", console: "info" } as const;

export function patchOf(a: Args): RolePatch {
  const p: RolePatch = {};
  if (a.flags.has("description")) p.description = flag(a, "description") ?? "";
  if (a.flags.has("use-for"))
    throw new UsageError("--use-for is now part of --description: one text saying what the role is for, what it's best at and its limits");
  if (a.flags.has("prompt")) p.prompt = flag(a, "prompt") ?? "";
  if (a.flags.has("kind")) p.kind = flag(a, "kind") as RoleKind;
  if (a.flags.has("tier")) p.tier = flag(a, "tier") as "frontier" | "small";
  if (a.flags.has("skills")) p.skills = flags(a, "skills");
  if (a.flags.has("domains")) p.domains = flags(a, "domains");
  if (a.flags.has("tools")) p.tools = flags(a, "tools") as Tool[];
  if (a.flags.has("read-only")) p.read_only = bool(a, "read-only");
  if (a.flags.has("budget")) {
    const n = Number(flag(a, "budget"));
    if (!Number.isInteger(n)) throw new UsageError("--budget is a whole number of tokens");
    p.budget = n;
  }
  return p;
}
