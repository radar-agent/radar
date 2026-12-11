// Versions of a role: what an experiment of kind role tries (src/evals/experiments.ts). A version is the role with one
// change to its prompt, description, skills, tools, budget or the rest (a RolePatch), written whole beside your roles
// under its experiment's id (src/roles/roles.ts, variantPath); a run an experiment chose starts as it. The role itself
// changes only when a version wins and is applied, through the role editor, keeping what puts it back.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Actor, Db } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { agentGrants, isAgent, type RolePatch, roleTextWith, setRole, undoOf, widens } from "../roles/edit.ts";
import { loadRole, variantPath } from "../roles/roles.ts";
import { ImproveError } from "./controls.ts";

/** What a role experiment's incumbent arm is: the role as it's written now. */
export const AS_WRITTEN = "as written";

/** A change and its line for people: what a role experiment or improvement keeps in its `change` column. */
export type RoleChangeRecord = { summary: string; patch: RolePatch };

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** A change in a line: which fields, and what to. A prompt that keeps the role's and adds to it shows what it adds. */
export function summarize(home: Home, role: string, patch: RolePatch): string {
  const body = loadRole(home, role).body;
  const parts: string[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (k === "prompt") {
      const p = String(v);
      parts.push(
        p.startsWith(body) && p.length > body.length
          ? `prompt + "${clip(p.slice(body.length), 120)}"`
          : `prompt rewritten (${words(p)} words, was ${words(body)})`,
      );
    } else if (k === "description") parts.push(`description "${clip(String(v), 80)}"`);
    else parts.push(`${k.replace(/_/g, "-")} ${Array.isArray(v) ? v.join(", ") || "none" : String(v)}`);
  }
  return parts.join("; ");
}

export const readChange = (json: string | null): RoleChangeRecord | null => (json ? (JSON.parse(json) as RoleChangeRecord) : null);

/** Whether `actor` may have a role run with what `patch` widens (tools, read-only, commits, MCP servers, services): the
 *  person always; an agent or Radar's own processes only when the person's autonomy ceiling is drive. */
export function mayWiden(home: Home, actor: Actor, role: string, patch: RolePatch): string | null {
  const w = Object.keys(widens(home, role, patch));
  if (!w.length || agentGrants(home)) return null;
  if (!isAgent(actor) && String(actor).startsWith("human:")) return null;
  return `it widens what ${role} may do (${w.join(", ")}): that's the person's to grant (or Radar's, with General's autonomy ceiling at drive)`;
}

/** Writes version `id` of `role`: the role as written with `patch`. It must load as a role, or nothing is kept. */
export function writeVersion(home: Home, role: string, id: string, patch: RolePatch): void {
  const path = variantPath(home, id);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, roleTextWith(home, role, patch, { role }));
  try {
    loadRole(home, role, id);
  } catch (e) {
    rmSync(path, { force: true });
    throw e;
  }
}

/** Applies a change to the role itself, recorded as `actor`'s, and returns what puts it back. */
export function applyChange(db: Db, home: Home, actor: Actor, role: string, patch: RolePatch): RolePatch {
  const undo = undoOf(home, role, patch);
  const r = setRole(db, home, actor, role, patch);
  if (r.pending) throw new ImproveError(`${role} wasn't changed fully: ${Object.keys(r.pending).join(", ")} wait for the person`);
  return undo;
}
