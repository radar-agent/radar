// Creating and changing roles: from the CLI (`radar role`), the web UI's Roles page, or the lead when the person asks.
// A role stays a file: a change writes your home's copy (~/.radar/roles/<name>.md), which overrides the app's built-in
// one, and the text it replaced goes into the event log (`role_changed`), so any change can be undone. Removing your
// copy of a built-in role puts the built-in back.
//
// What a role may do is the person's alone: its tools and whether it's read-only change only by the person (an agent
// that could widen a role's tools could talk itself into a shell). A new role starts read-only with the research tools;
// one copied from another (`from`) takes its tools, but never what makes a role Radar itself (persona, configures).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import { openTicketsOnRole, roleChange, roleChanges } from "../data/queries/roles.ts";
import { TOOLS, type Tool } from "../harness/harness.ts";
import { APP_DEFAULTS, type Home } from "../lib/home.ts";
import { frontmatter, readLayered, resolveFile } from "../lib/layers.ts";
import { describe, listRoles, loadRole, ROLE_KINDS, type Role, RoleError, type RoleKind } from "./roles.ts";

/** A role as the CLI and the UI show it: the role, where its file is, and whether it's Radar's or yours. */
export type RoleInfo = Role & {
  /** Which copy is in use: yours (home, or a trusted project's) or the app's built-in one. */
  layer: "app" | "home" | "project";
  /** It ships with Radar (your copy, if any, overrides it; removing yours puts it back). */
  builtIn: boolean;
  path: string;
};

/** What can change. `prompt` is the role's body. */
export type RolePatch = {
  description?: string;
  kind?: RoleKind;
  prompt?: string;
  tier?: "frontier" | "small";
  skills?: string[];
  domains?: string[];
  budget?: number;
  tools?: Tool[];
  read_only?: boolean;
};

/** Fields only the person changes: what a role may do. */
export const PERSON_ONLY: (keyof RolePatch)[] = ["tools", "read_only"];
const isAgent = (actor: Actor) => String(actor).startsWith("agent:");
const NAME = /^[a-z][a-z0-9-]{1,30}$/;
const builtIn = (name: string) => existsSync(join(APP_DEFAULTS, "roles", `${name}.md`));
const homeFile = (home: Home, name: string) => join(home.roles, `${name}.md`);

export function roleInfo(home: Home, name: string): RoleInfo {
  const role = loadRole(home, name);
  const at = resolveFile(home, "roles", `${name}.md`);
  return { ...role, layer: at?.layer ?? "app", builtIn: builtIn(name), path: at?.path ?? "" };
}

/** Every role, workers first; one whose file doesn't load is left out (its error shows in `radar role show`). */
export function listRoleInfo(home: Home): RoleInfo[] {
  return listRoles(home)
    .flatMap((n) => {
      try {
        return [roleInfo(home, n)];
      } catch {
        return [];
      }
    })
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "worker" ? -1 : 1));
}

// The frontmatter, in a stable order; keys this module doesn't know keep their place at the end.
const ORDER = ["description", "kind", "tools", "tier", "persona", "configures", "domains", "skills", "read_only", "commits", "budget"];
function serialize(data: Record<string, string | string[] | number>, body: string): string {
  const line = (k: string, v: string | string[] | number) =>
    `${k}: ${Array.isArray(v) ? `[${v.join(", ")}]` : String(v).replace(/\s*\n\s*/g, " ")}`;
  const keys = [...ORDER.filter((k) => k in data), ...Object.keys(data).filter((k) => !ORDER.includes(k))];
  return `---\n${keys.map((k) => line(k, data[k] as string | string[] | number)).join("\n")}\n---\n${body.trim()}\n`;
}

function check(patch: RolePatch, actor: Actor): void {
  if (isAgent(actor)) {
    const theirs = PERSON_ONLY.filter((k) => patch[k] !== undefined);
    if (theirs.length)
      throw new RoleError(
        `a role's ${theirs.join(" and ")} change only by the person (what a role may do is theirs): ask them to set it on the Roles page or with radar role set`,
      );
  }
  if (patch.kind !== undefined && !ROLE_KINDS.includes(patch.kind)) throw new RoleError(`kind is ${ROLE_KINDS.join(" or ")}`);
  if (patch.tier !== undefined && patch.tier !== "frontier" && patch.tier !== "small") throw new RoleError("tier is frontier or small");
  for (const t of patch.tools ?? []) if (!TOOLS.includes(t)) throw new RoleError(`unknown tool ${t} (${TOOLS.join(", ")})`);
  if (patch.budget !== undefined && (!Number.isInteger(patch.budget) || patch.budget < 1000 || patch.budget > 60000))
    throw new RoleError("budget is a token count, 1000 to 60000");
  if (patch.prompt !== undefined && !patch.prompt.trim()) throw new RoleError("a role needs a prompt");
}

function apply(data: Record<string, string | string[] | number>, patch: RolePatch): void {
  if ("use_for" in data) {
    data.description = describe(data);
    delete data.use_for;
  }
  for (const k of ["description", "kind", "tier"] as const) if (patch[k] !== undefined) data[k] = String(patch[k]).trim();
  for (const k of ["skills", "domains", "tools"] as const)
    if (patch[k] !== undefined) data[k] = (patch[k] as string[]).map((x) => x.trim()).filter(Boolean);
  if (patch.budget !== undefined) data.budget = patch.budget;
  if (patch.read_only !== undefined) data.read_only = patch.read_only ? "true" : "false";
}

/** Writes your copy of `name` and records the change. The new text must load as a role, or nothing is written. */
function write(db: Db, home: Home, actor: Actor, name: string, text: string, why: Record<string, unknown>): RoleInfo {
  const path = homeFile(home, name);
  const previous = existsSync(path) ? readFileSync(path, "utf8") : null;
  mkdirSync(home.roles, { recursive: true });
  writeFileSync(path, text);
  try {
    loadRole(home, name);
  } catch (e) {
    if (previous === null) rmSync(path, { force: true });
    else writeFileSync(path, previous);
    throw e;
  }
  event(db, actor, "role_changed", null, { role: name, previous, ...why });
  return roleInfo(home, name);
}

/** Changes a role. A built-in one gets your copy, which overrides it from then on. */
export function setRole(db: Db, home: Home, actor: Actor, name: string, patch: RolePatch): RoleInfo {
  check(patch, actor);
  const text = readLayered(home, "roles", `${name}.md`);
  if (text === null) throw new RoleError(`no role ${name} (radar role list)`);
  if (patch.kind !== undefined && builtIn(name) && patch.kind !== loadRole(home, name).kind)
    throw new RoleError(`${name} is one of Radar's own ${loadRole(home, name).kind} roles: its kind stays`);
  const { data, body } = frontmatter(text);
  apply(data, patch);
  const fields = Object.keys(patch).filter((k) => patch[k as keyof RolePatch] !== undefined);
  return write(db, home, actor, name, serialize(data, patch.prompt ?? body), { fields });
}

const STARTER = `You are a Radar worker on one ticket. Do what the ticket asks, within its brief, and say what you couldn't do or
verify. Hand back with \`radar done <ticket> --handoff "<what you did, what's left, with pointers>"\`.`;

/** A new role: a copy of `from` (its tools included, never its persona or settings powers), or a read-only starter. */
export function createRole(db: Db, home: Home, actor: Actor, name: string, patch: RolePatch & { from?: string }): RoleInfo {
  if (!NAME.test(name))
    throw new RoleError(
      "a role's name is lowercase letters, digits and dashes, 2 to 31 characters (it's what tickets name: --role <name>)",
    );
  if (readLayered(home, "roles", `${name}.md`) !== null)
    throw new RoleError(`there's already a role ${name} (radar role set ${name} … to change it)`);
  const { from, ...rest } = patch;
  check(rest, actor);
  let data: Record<string, string | string[] | number>;
  let body: string;
  if (from) {
    const text = readLayered(home, "roles", `${from}.md`);
    if (text === null) throw new RoleError(`no role ${from} to copy (radar role list)`);
    ({ data, body } = frontmatter(text));
    for (const k of ["persona", "configures"]) delete data[k];
    data.kind = "worker";
  } else {
    data = {
      tools: ["read", "grep", "find", "bash", "web"],
      tier: "frontier",
      kind: "worker",
      domains: ["process"],
      skills: ["handoff"],
      read_only: "true",
      budget: 8000,
    };
    body = STARTER;
  }
  if (!rest.description?.trim())
    throw new RoleError(
      "a new role needs a description: what it's for, what it's best at and its limits, which is how the lead chooses it (--description \"…\")",
    );
  apply(data, rest);
  return write(db, home, actor, name, serialize(data, rest.prompt ?? body), { created: true, from: from ?? null });
}

/** Removes your copy: a built-in role goes back to Radar's; one of yours is gone. One that open tickets name stays. */
export function removeRole(db: Db, home: Home, actor: Actor, name: string): string {
  const path = homeFile(home, name);
  if (!existsSync(path))
    throw new RoleError(builtIn(name) ? `${name} is already Radar's built-in role` : `no role ${name} of yours (radar role list)`);
  if (!builtIn(name)) {
    const open = openTicketsOnRole(db, name);
    if (open.length) throw new RoleError(`open tickets use ${name} (${open.join(", ")}): give them another role first`);
  }
  const previous = readFileSync(path, "utf8");
  rmSync(path);
  event(db, actor, "role_changed", null, { role: name, previous, removed: true });
  return builtIn(name) ? `${name} is back to Radar's built-in role` : `removed ${name}`;
}

export type RoleChange = { seq: number; at: number; actor: string; role: string; what: string };

/** A role's changes (or every role's), newest first. */
export function roleHistory(db: Db, name?: string): RoleChange[] {
  const rows = roleChanges(db);
  return rows
    .map((e) => {
      const p = JSON.parse(e.payload) as { role: string; created?: boolean; removed?: boolean; restored?: number; fields?: string[] };
      const what = p.created
        ? "created"
        : p.removed
          ? "your copy removed"
          : p.restored
            ? `restored to before #${p.restored}`
            : `changed ${(p.fields ?? []).join(", ")}`;
      return { seq: e.seq, at: e.at, actor: e.actor, role: p.role, what };
    })
    .filter((c) => !name || c.role === name);
}

/** Puts back what change #seq replaced (itself a change, so it can be undone too). */
export function restoreRole(db: Db, home: Home, actor: Actor, seq: number): string {
  const e = roleChange(db, seq);
  if (!e) throw new RoleError(`no role change #${seq} (radar role history)`);
  const p = JSON.parse(e.payload) as { role: string; previous: string | null };
  const path = homeFile(home, p.role);
  // Putting back older text may put back older tools: the person's call, like any change to them.
  const sameTools = (now: string, then: string) => {
    const a = frontmatter(now).data;
    const b = frontmatter(then).data;
    return String(a.tools ?? "") === String(b.tools ?? "") && String(a.read_only ?? "") === String(b.read_only ?? "");
  };
  if (p.previous === null) {
    if (!existsSync(path)) throw new RoleError(`${p.role} has no copy of yours to take back`);
    const current = readFileSync(path, "utf8");
    if (isAgent(actor) && !builtIn(p.role)) throw new RoleError("removing a role is the person's or the lead's through radar role remove");
    if (isAgent(actor) && !sameTools(current, readFileSync(join(APP_DEFAULTS, "roles", `${p.role}.md`), "utf8")))
      throw new RoleError(`restoring #${seq} would change ${p.role}'s tools or read-only setting: that's the person's`);
    rmSync(path);
    event(db, actor, "role_changed", null, { role: p.role, previous: current, restored: seq });
    return builtIn(p.role) ? `${p.role} is back to Radar's built-in role` : `${p.role} removed (it didn't exist before #${seq})`;
  }
  const now = existsSync(path) ? readFileSync(path, "utf8") : (readLayered(home, "roles", `${p.role}.md`) ?? "");
  if (isAgent(actor) && !sameTools(now, p.previous))
    throw new RoleError(`restoring #${seq} would change ${p.role}'s tools or read-only setting: that's the person's`);
  write(db, home, actor, p.role, p.previous, { restored: seq });
  return `${p.role} is back to what it was before change #${seq}`;
}
