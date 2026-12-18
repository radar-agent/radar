// Creating and changing roles: from the CLI (`radar role`), the web UI's Roles page, or the lead when the person asks.
// A role stays a file: a change writes your home's copy (~/.radar/roles/<name>.md), which overrides the app's built-in
// one, and the text it replaced goes into the event log (`role_changed`), so any change can be undone. Removing your
// copy of a built-in role puts the built-in back.
//
// What a role may do is the person's alone: an agent (the lead included) sets everything else at once, and anything
// that widens what a role may do (more tools, read-only off, commits on, another MCP server or service) comes back as
// `pending` for the person to grant (src/roles/grant.ts), so an agent can't talk itself into a shell. Narrowing applies
// at once. When the person has set General's autonomy ceiling to drive (they let Radar go as far as it can), the agent's
// change applies whole and is recorded as granted that way (`granted: "autonomy"`). A new role starts read-only with the research tools; one copied from another (`from`) takes its tools and
// grants, but never what makes a role Radar itself (persona, configures).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listSkills } from "../context/skills.ts";
import { type Actor, type Db, event } from "../data/db.ts";
import { openTicketsOnRole, roleChange, roleChanges } from "../data/queries/roles.ts";
import { TOOLS, type Tool } from "../harness/harness.ts";
import { isPerson } from "../lib/actor.ts";
import { loadConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { frontmatter, type Layer, type Origin, readLayered, resolveFile, shippedFile } from "../lib/layers.ts";
import { LEVELS } from "../tasks/autonomy.ts";
import { describe, listRoles, loadRole, ROLE_KINDS, type Role, RoleError, type RoleKind } from "./roles.ts";

/** A role as the CLI and the UI show it: the role, where its file is, and whether it's Radar's or yours. */
export type RoleInfo = Role & {
  /** Which copy is in use: yours (home, or a trusted project's) or the app's built-in one. */
  layer: Layer["name"];
  /** It ships with Radar (your copy, if any, overrides it; removing yours puts it back). */
  builtIn: boolean;
  /** Where the copy in use came from: `built-in`, `yours`, `added` (a plugin you added), `made by Radar`
   *  (`withMakers` tells Radar's from yours). */
  origin: Origin;
  path: string;
};

/** A role's origin in a few words, for lists: `built-in`, `yours`, `yours, over the built-in`, `made by Radar`, or a
 *  plugin's (`from a plugin you added`). */
export function originTag(r: Pick<RoleInfo, "origin" | "layer" | "builtIn">): string {
  if (r.layer === "plugin")
    return r.origin === "built-in"
      ? "from a built-in plugin"
      : r.origin === "made by Radar"
        ? "from a plugin Radar made"
        : "from a plugin you added";
  if (r.origin === "built-in") return "built-in";
  return r.builtIn ? `${r.origin}, over the built-in` : r.origin;
}

/** Roles with the ones Radar (the lead) created told from yours: a role in your home that the lead created (its latest
 *  creation, if it was removed and made again) is `made by Radar`. */
export function withMakers<T extends RoleInfo>(db: Db, roles: T[]): T[] {
  const firsts = new Map<string, string>();
  for (const c of roleChanges(db)) {
    const p = JSON.parse(c.payload) as { role?: string; previous?: string | null; removed?: boolean; restored?: number };
    if (p.role && p.previous === null && !p.removed && p.restored === undefined && !firsts.has(p.role)) firsts.set(p.role, c.actor);
  }
  return roles.map((r) => {
    const by = firsts.get(r.name);
    return r.origin === "yours" && by && (by === "agent:lead" || by.endsWith(" via lead")) ? { ...r, origin: "made by Radar" } : r;
  });
}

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
  /** false: it works without changing its checkout's history, and what it leaves is discarded (a reviewer). */
  commits?: boolean;
  mcp?: string[];
  services?: string[];
  /** Plugins it uses: their skills, MCP servers and `bin/` commands. */
  plugins?: string[];
  /** Makes it a script role whose body is these commands, one per line (src/conductor/script.ts); "" makes it an
   *  agent's role again, whose body `prompt` then gives. */
  script?: string;
  /** A script role's named exits, `2=handed-on` (src/roles/roles.ts); "" drops them. */
  exits?: string;
};

/** A role as written, after a change: the role, and what an agent asked for that only the person grants (null: none). */
export type RoleResult = RoleInfo & { pending: RolePatch | null; granted?: boolean };

/** An ask's context ref for a grant (src/roles/grant.ts): the role and the change, whole, so the answer applies exactly
 * what was asked. */
export const GRANT_REF = "role-grant:";

export const grantRef = (role: string, pending: RolePatch): string => `${GRANT_REF}${role}|${JSON.stringify(pending)}`;

/** The role and change a `role-grant:` ref carries. */
export function readGrantRef(ref: string): { role: string; patch: RolePatch } {
  const body = ref.slice(GRANT_REF.length);
  const bar = body.indexOf("|");
  return { role: body.slice(0, bar), patch: JSON.parse(body.slice(bar + 1)) as RolePatch };
}

/** Fields that say what a role may do: an agent narrows them, and only the person widens them. */
export const GRANTS: (keyof RolePatch)[] = ["tools", "read_only", "commits", "mcp", "services", "plugins"];
/** An agent, however its command is recorded (`human:<you> via lead` is the lead in your session; `via ui` is you). */
export const isAgent = (actor: Actor) => String(actor).startsWith("agent:") || (/ via /.test(String(actor)) && !isPerson(actor));
const listOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? v.split(",").map((x) => x.trim()) : [];

/** What `patch` would widen, from the role's file as it stands: the part only the person grants. */
function widening(data: Record<string, unknown>, patch: RolePatch): RolePatch {
  const readOnly = String(data.read_only ?? "false") === "true";
  const commits = !readOnly && String(data.commits ?? "true") !== "false";
  const adds = (now: unknown, next?: string[]) => next?.some((x) => !listOf(now).includes(x)) ?? false;
  const w: RolePatch = {};
  if (adds(data.tools, patch.tools)) w.tools = patch.tools as Tool[];
  if (patch.read_only === false && readOnly) w.read_only = false;
  if (patch.commits === true && !commits) w.commits = true;
  if (adds(data.mcp, patch.mcp)) w.mcp = patch.mcp as string[];
  if (adds(data.services, patch.services)) w.services = patch.services as string[];
  // A plugin brings its MCP servers and commands with its skills, so adding one widens the role like adding a server.
  if (adds(data.plugins, patch.plugins)) w.plugins = patch.plugins as string[];
  return w;
}

/** An agent may widen a role on its own: the person set General's autonomy ceiling to drive. Only the person sets the
 * ceiling (setAutonomy), and the lead may raise the level up to it, so the ceiling, not the level, decides. */
export const agentGrants = (home: Home): boolean => loadConfig(home).autonomyMax >= LEVELS.indexOf("drive");

/** Splits an agent's change into what applies now and what waits for the person; the person's applies whole, and so
 * does an agent's when the person lets it grant (agentGrants). */
function split(
  home: Home,
  actor: Actor,
  data: Record<string, unknown>,
  patch: RolePatch,
): { now: RolePatch; pending: RolePatch | null; granted: boolean } {
  if (!isAgent(actor)) return { now: patch, pending: null, granted: false };
  if (agentGrants(home)) return { now: patch, pending: null, granted: Object.keys(widening(data, patch)).length > 0 };
  const pending = widening(data, patch);
  const now = { ...patch };
  for (const k of Object.keys(pending)) delete now[k as keyof RolePatch];
  return { now, pending: Object.keys(pending).length ? pending : null, granted: false };
}
const NAME = /^[a-z][a-z0-9-]{1,30}$/;
/** It ships with Radar (the app's, a module's) or with a plugin: removing your copy puts that one back. */
const builtIn = (home: Home, name: string) => shippedFile(home, "roles", `${name}.md`) !== null;
/** What removing your copy of `name` puts back, in words. */
const shippedWords = (home: Home, name: string) =>
  shippedFile(home, "roles", `${name}.md`)?.layer === "plugin" ? `its plugin's ${name}` : `Radar's built-in role`;
const homeFile = (home: Home, name: string) => join(home.roles, `${name}.md`);

export function roleInfo(home: Home, name: string): RoleInfo {
  const role = loadRole(home, name);
  const at = resolveFile(home, "roles", `${name}.md`);
  return { ...role, layer: at?.layer ?? "app", builtIn: builtIn(home, name), origin: at?.origin ?? "built-in", path: at?.path ?? "" };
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
const ORDER = [
  "description",
  "kind",
  "script",
  "exits",
  "tools",
  "tier",
  "persona",
  "configures",
  "domains",
  "skills",
  "plugins",
  "mcp",
  "services",
  "read_only",
  "commits",
  "budget",
];
function serialize(data: Record<string, string | string[] | number>, body: string): string {
  const line = (k: string, v: string | string[] | number) =>
    `${k}: ${Array.isArray(v) ? `[${v.join(", ")}]` : String(v).replace(/\s*\n\s*/g, " ")}`;
  const keys = [...ORDER.filter((k) => k in data), ...Object.keys(data).filter((k) => !ORDER.includes(k))];
  return `---\n${keys.map((k) => line(k, data[k] as string | string[] | number)).join("\n")}\n---\n${body.trim()}\n`;
}

function check(home: Home, patch: RolePatch): void {
  if (patch.skills?.length) {
    const known = new Set(listSkills(home).map((s) => s.name));
    const unknown = patch.skills.filter((n) => n !== "*" && !known.has(n.trim()));
    if (unknown.length) throw new RoleError(`no skill ${unknown.join(", ")} (radar skill list; radar skill new <name> writes one)`);
  }
  if (patch.kind !== undefined && !ROLE_KINDS.includes(patch.kind)) throw new RoleError(`kind is ${ROLE_KINDS.join(" or ")}`);
  if (patch.tier !== undefined && patch.tier !== "frontier" && patch.tier !== "small") throw new RoleError("tier is frontier or small");
  for (const t of patch.tools ?? []) if (!TOOLS.includes(t)) throw new RoleError(`unknown tool ${t} (${TOOLS.join(", ")})`);
  if (patch.budget !== undefined && (!Number.isInteger(patch.budget) || patch.budget < 1000 || patch.budget > 60000))
    throw new RoleError("budget is a token count, 1000 to 60000");
  if (patch.prompt !== undefined && !patch.prompt.trim()) throw new RoleError("a role needs a prompt");
  if (patch.script !== undefined && patch.prompt !== undefined && patch.script.trim())
    throw new RoleError("a script role's body is its commands: give --script or --prompt, not both");
}

function apply(data: Record<string, string | string[] | number>, patch: RolePatch): void {
  if ("use_for" in data) {
    data.description = describe(data);
    delete data.use_for;
  }
  for (const k of ["description", "kind", "tier"] as const) if (patch[k] !== undefined) data[k] = String(patch[k]).trim();
  for (const k of ["skills", "domains", "tools", "mcp", "services", "plugins"] as const)
    if (patch[k] !== undefined) data[k] = (patch[k] as string[]).map((x) => x.trim()).filter(Boolean);
  if (patch.budget !== undefined) data.budget = patch.budget;
  if (patch.read_only !== undefined) data.read_only = patch.read_only ? "true" : "false";
  if (patch.commits !== undefined) data.commits = patch.commits ? "true" : "false";
  if (patch.script?.trim()) data.script = "true";
  else if (patch.script !== undefined) delete data.script;
  if (patch.exits?.trim()) data.exits = patch.exits.trim();
  else if (patch.exits !== undefined || patch.script === "") delete data.exits;
}

/** The body a change leaves: a script's commands in a fenced block, else the new prompt, else the body as it was. */
const bodyWith = (patch: RolePatch, body: string): string =>
  patch.script?.trim() ? ["```sh", patch.script.trim(), "```"].join("\n") : (patch.prompt ?? body);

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

/** The text `name` would have with `patch` applied, nothing written: what a version of the role is made from. `extra`
 *  adds frontmatter keys (a version names its role). */
export function roleTextWith(home: Home, name: string, patch: RolePatch, extra: Record<string, string> = {}): string {
  check(home, patch);
  const text = readLayered(home, "roles", `${name}.md`);
  if (text === null) throw new RoleError(`no role ${name} (radar role list)`);
  const { data, body } = frontmatter(text);
  apply(data, patch);
  Object.assign(data, extra);
  return serialize(data, bodyWith(patch, body));
}

/** The change that puts back what `patch` would replace on `name` as it stands: the same fields, their values now. */
export function undoOf(home: Home, name: string, patch: RolePatch): RolePatch {
  const r = loadRole(home, name);
  const now: Required<RolePatch> = {
    description: r.description,
    kind: r.kind,
    prompt: r.body,
    tier: r.tier,
    skills: r.skills,
    domains: r.domains,
    budget: r.budget,
    tools: r.tools,
    read_only: r.readOnly,
    commits: r.commits,
    mcp: r.mcp,
    services: r.services,
    plugins: r.plugins,
    script: r.script ? r.script.join("\n") : "",
    exits: Object.entries(r.exits)
      .map(([code, o]) => `${code}=${o}`)
      .join(", "),
  };
  // Undoing a change to or from a script puts back the body it replaced as well.
  const keys = "script" in patch && !r.script ? [...new Set([...Object.keys(patch), "prompt"])] : Object.keys(patch);
  return Object.fromEntries(keys.map((k) => [k, now[k as keyof RolePatch]])) as RolePatch;
}

/** What `patch` would widen on `name` as it stands: the part only the person grants (empty: nothing). */
export function widens(home: Home, name: string, patch: RolePatch): RolePatch {
  const text = readLayered(home, "roles", `${name}.md`);
  if (text === null) throw new RoleError(`no role ${name} (radar role list)`);
  return widening(frontmatter(text).data, patch);
}

/** A role's frontmatter as your copy of it starts: a plugin's role (Claude Code's agent format) in Radar's, with its tools
 *  and plugins as Radar read them and Claude Code's own keys (`name`, `model`) left out. */
function ownFrontmatter(home: Home, name: string, text: string): ReturnType<typeof frontmatter> {
  const fm = frontmatter(text);
  if (resolveFile(home, "roles", `${name}.md`)?.layer !== "plugin") return fm;
  const r = loadRole(home, name);
  const { name: _n, model: _m, ...rest } = fm.data;
  return { data: { ...rest, tools: r.tools, plugins: r.plugins }, body: fm.body };
}

/** Changes a role. A built-in one gets your copy, which overrides it from then on. What an agent asks for that widens
 * the role isn't written: it comes back as `pending`, for the person to grant. */
export function setRole(db: Db, home: Home, actor: Actor, name: string, patch: RolePatch): RoleResult {
  check(home, patch);
  const text = readLayered(home, "roles", `${name}.md`);
  if (text === null) throw new RoleError(`no role ${name} (radar role list)`);
  if (patch.kind !== undefined && builtIn(home, name) && patch.kind !== loadRole(home, name).kind)
    throw new RoleError(`${name} is one of Radar's own ${loadRole(home, name).kind} roles: its kind stays`);
  const { data, body } = ownFrontmatter(home, name, text);
  const { now, pending, granted } = split(home, actor, data, patch);
  const fields = Object.keys(now).filter((k) => now[k as keyof RolePatch] !== undefined);
  if (!fields.length) return { ...roleInfo(home, name), pending };
  apply(data, now);
  const why = { fields, ...(granted ? { granted: "autonomy" } : {}) };
  return { ...write(db, home, actor, name, serialize(data, bodyWith(now, body)), why), pending, granted };
}

const STARTER = `You are a Radar worker on one ticket. Do what the ticket asks, within its brief, and say what you couldn't do or
verify. Hand back with \`radar done <ticket> --handoff "<what you did, what's left, with pointers>"\`.`;

/** A new role: a copy of `from` (its tools included, never its persona or settings powers), or a read-only starter. */
export function createRole(db: Db, home: Home, actor: Actor, name: string, patch: RolePatch & { from?: string }): RoleResult {
  if (!NAME.test(name))
    throw new RoleError(
      "a role's name is lowercase letters, digits and dashes, 2 to 31 characters (it's what tickets name: --role <name>)",
    );
  if (readLayered(home, "roles", `${name}.md`) !== null)
    throw new RoleError(`there's already a role ${name} (radar role set ${name} … to change it)`);
  const { from, ...rest } = patch;
  check(home, rest);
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
  const { now, pending, granted } = split(home, actor, data, rest);
  apply(data, now);
  const why = { created: true, from: from ?? null, ...(granted ? { granted: "autonomy" } : {}) };
  return { ...write(db, home, actor, name, serialize(data, bodyWith(now, body)), why), pending, granted };
}

/** Removes your copy: a built-in role goes back to Radar's; one of yours is gone. One that open tickets name stays. */
export function removeRole(db: Db, home: Home, actor: Actor, name: string): string {
  const path = homeFile(home, name);
  if (!existsSync(path))
    throw new RoleError(
      builtIn(home, name) ? `${name} is already ${shippedWords(home, name)}` : `no role ${name} of yours (radar role list)`,
    );
  if (!builtIn(home, name)) {
    const open = openTicketsOnRole(db, name);
    if (open.length) throw new RoleError(`open tickets use ${name} (${open.join(", ")}): give them another role first`);
  }
  const previous = readFileSync(path, "utf8");
  rmSync(path);
  event(db, actor, "role_changed", null, { role: name, previous, removed: true });
  return builtIn(home, name) ? `${name} is back to ${shippedWords(home, name)}` : `removed ${name}`;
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
    return GRANTS.every((k) => String(a[k] ?? "") === String(b[k] ?? ""));
  };
  if (p.previous === null) {
    if (!existsSync(path)) throw new RoleError(`${p.role} has no copy of yours to take back`);
    const current = readFileSync(path, "utf8");
    if (isAgent(actor) && !builtIn(home, p.role))
      throw new RoleError("removing a role is the person's or the lead's through radar role remove");
    if (
      isAgent(actor) &&
      !agentGrants(home) &&
      !sameTools(current, readFileSync((shippedFile(home, "roles", `${p.role}.md`) as { path: string }).path, "utf8"))
    )
      throw new RoleError(
        `restoring #${seq} would change what ${p.role} may do (its tools, read-only, commits, MCP servers or services): that's the person's`,
      );
    rmSync(path);
    event(db, actor, "role_changed", null, { role: p.role, previous: current, restored: seq });
    return builtIn(home, p.role)
      ? `${p.role} is back to ${shippedWords(home, p.role)}`
      : `${p.role} removed (it didn't exist before #${seq})`;
  }
  const now = existsSync(path) ? readFileSync(path, "utf8") : (readLayered(home, "roles", `${p.role}.md`) ?? "");
  if (isAgent(actor) && !agentGrants(home) && !sameTools(now, p.previous))
    throw new RoleError(
      `restoring #${seq} would change what ${p.role} may do (its tools, read-only, commits, MCP servers or services): that's the person's`,
    );
  write(db, home, actor, p.role, p.previous, { restored: seq });
  return `${p.role} is back to what it was before change #${seq}`;
}
