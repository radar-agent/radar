// Roles: what kind of agent a job gets. A role is a small markdown file (defaults/roles/<name>.md, overridable in your
// home) whose frontmatter describes it (see Role) and whose body is the role's prompt. Creating and editing them:
// src/roles/edit.ts.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TOOLS, type Tool } from "../harness/harness.ts";
import type { Tier } from "../lib/config.ts";
import { EFFORT_LEVELS, type EffortLevel } from "../lib/effort.ts";
import type { Home } from "../lib/home.ts";
import { frontmatter, listLayered, resolveFile } from "../lib/layers.ts";

export const ROLE_KINDS = ["worker", "system"] as const;
export type RoleKind = (typeof ROLE_KINDS)[number];

export type Role = {
  name: string;
  /** What it's for, what it's best at and its limits: what the lead reads when it chooses a ticket's role. */
  description: string;
  /** worker: the lead may give it tickets. system: Radar runs it itself (the lead, the gate's reviewers, the ingester). */
  kind: RoleKind;
  tools: Tool[];
  tier: Tier;
  /** The effort every run of the role thinks at, whatever its configurations, the ticket's risk or an advisor say; null
   *  when the role leaves it to them. */
  effort: EffortLevel | null;
  /** Rule domains that apply (code, comms, docs, process…). */
  domains: string[];
  /** Skills the role can see (names); [] for none, ["*"] for all. */
  skills: string[];
  /** Plugins it uses, by name: every skill (`<plugin>:<skill>`), MCP server and `bin/` command each one has, beside the
   *  skills and servers it names one by one. */
  plugins: string[];
  /** MCP servers it gets the tools of, by name (a connected service's or one from `radar mcp add`), beside the roles
   *  each server names itself. */
  mcp: string[];
  /** Services whose read actions it may run (`radar <service> <verb>`), beside the readers each service names. */
  services: string[];
  /** Read-only roles may only run commands that don't change anything. */
  readOnly: boolean;
  /** false: the role works in a checkout without changing its history (a reviewer): no commits, merges, rebases or
   * branch changes, and whatever it leaves is discarded when the checkout goes back, never saved as work. */
  commits: boolean;
  /** Radar settings this role may change through the CLI, because the person is there and asked (e.g. "repo" for the
   * interviewer adding a repo they named). Every other role may change none. */
  configures: string[];
  /** A role that is Radar talking with the person (the lead, the interviewer): it gets the full persona, Radar's own
   * voice, and where things stand. Workers get none of that: they get their task. */
  persona: boolean;
  /** Token budget for the compiled starting context. */
  budget: number;
  body: string;
  /** The version of the role this is (a variant an experiment runs), or null for the role as written. */
  variant: string | null;
  /** A script role (`script: true`): the commands its run runs in order instead of starting an agent, one per line of
   *  its body (a line ending in `\` continues on the next; `#` starts a comment), each checked by the policy as an
   *  agent's shell command is, so it needs `bash` among its tools. Null for an agent's role. */
  script: string[] | null;
  /** A script role's exit codes that end its run by a named outcome instead of failing: `exits: 2=handed-on` in its
   *  frontmatter. `handed-on` passes the work to the next role in line on purpose. */
  exits: Record<number, ScriptOutcome>;
};

/** The ways a script role's run may end besides done and failed. */
export const SCRIPT_OUTCOMES = ["handed-on"] as const;
export type ScriptOutcome = (typeof SCRIPT_OUTCOMES)[number];

/** A script role's `exits`: `2=handed-on, 3=handed-on`, or a list of them. */
function exitsOf(name: string, v: unknown, script: boolean): Record<number, ScriptOutcome> {
  if (v === undefined || v === "") return {};
  if (!script) throw new RoleError(`role ${name}: exits are a script role's`);
  const out: Record<number, ScriptOutcome> = {};
  for (const part of (Array.isArray(v) ? v : String(v).split(",")).map((x) => String(x).trim()).filter(Boolean)) {
    const m = /^(\d{1,3})\s*=\s*([a-z-]+)$/.exec(part);
    const code = m ? Number(m[1]) : NaN;
    if (!m || code < 1 || code > 255 || !SCRIPT_OUTCOMES.includes(m[2] as ScriptOutcome))
      throw new RoleError(`role ${name}: an exit is <code 1-255>=<${SCRIPT_OUTCOMES.join(" | ")}>, not "${part}"`);
    out[code] = m[2] as ScriptOutcome;
  }
  return out;
}

export class RoleError extends Error {
  override name = "RoleError";
}

const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? v.split(",").map((s) => s.trim()) : [];

/** Claude Code's tool names, as a plugin's agents (`agents/*.md`) list them, in Radar's (case aside). */
const CLAUDE_TOOLS: Record<string, Tool> = {
  multiedit: "edit",
  notebookedit: "edit",
  glob: "find",
  ls: "read",
  websearch: "web",
  webfetch: "web",
  artifact: "artifacts",
};
/** A role from a plugin that lists no tools: the read-only research tools, never more than its author named. */
const PLUGIN_ROLE_TOOLS: Tool[] = ["read", "grep", "find", "web"];

/** A role's tools from its frontmatter. In a plugin's role, Claude Code's names are read as Radar's and a tool Radar
 *  doesn't give (Task, an MCP tool) is passed over; anywhere else an unknown tool is an error. */
function toolsOf(name: string, v: unknown, fromPlugin: boolean): Tool[] {
  if (fromPlugin && (v === undefined || v === "")) return PLUGIN_ROLE_TOOLS;
  const out: Tool[] = [];
  for (const raw of list(v)) {
    const k = raw.trim().toLowerCase();
    const t = (TOOLS as readonly string[]).includes(k) ? (k as Tool) : fromPlugin ? CLAUDE_TOOLS[k] : undefined;
    if (t) {
      if (!out.includes(t)) out.push(t);
    } else if (!fromPlugin) throw new RoleError(`role ${name}: unknown tool ${raw} (${TOOLS.join(", ")})`);
  }
  return out;
}

/** The role's description. A `use_for` line is read as the rest of the description, and the next edit of the role
 * writes them as one (src/roles/edit.ts). */
export const describe = (data: Record<string, unknown>): string =>
  [data.description, data.use_for]
    .map((v) => String(v ?? "").trim())
    .filter(Boolean)
    .join(" ");

/** Where a version of a role is kept: a whole role file, named by its id, beside your roles. */
export const variantPath = (home: Home, id: string) => join(home.roles, "variants", `${id}.md`);

/** A role as written, or a version of it (`variant`: a whole role file under variants/ naming this role), which a run
 *  is started as when an advisor chose one (an experiment's challenger). A version keeps the role's name. */
export function loadRole(home: Home, name: string, variant?: string | null): Role {
  const at = variant ? null : resolveFile(home, "roles", `${name}.md`);
  const text = variant
    ? existsSync(variantPath(home, variant))
      ? readFileSync(variantPath(home, variant), "utf8")
      : null
    : at
      ? readFileSync(at.path, "utf8")
      : null;
  if (text === null)
    throw new RoleError(
      variant ? `no version ${variant} of role ${name}` : `no role ${name} (defaults/roles/${name}.md or ${home.roles}/${name}.md)`,
    );
  const { data, body } = frontmatter(text);
  if (variant && String(data.role ?? "") !== name) throw new RoleError(`version ${variant} is of role ${String(data.role)}, not ${name}`);
  const tools = toolsOf(name, data.tools, at?.layer === "plugin");
  const tier = String(data.tier ?? "frontier");
  if (tier !== "frontier" && tier !== "small") throw new RoleError(`role ${name}: tier is frontier or small`);
  const effort = data.effort === undefined || data.effort === null || data.effort === "" ? null : String(data.effort);
  if (effort !== null && !EFFORT_LEVELS.includes(effort as EffortLevel))
    throw new RoleError(`role ${name}: effort is one of ${EFFORT_LEVELS.join(", ")}`);
  const kind = String(data.kind ?? "worker");
  if (!ROLE_KINDS.includes(kind as RoleKind)) throw new RoleError(`role ${name}: kind is ${ROLE_KINDS.join(" or ")}`);
  const script = String(data.script ?? "false") === "true" ? scriptLines(body) : null;
  if (script && !script.length) throw new RoleError(`role ${name}: a script role's body has its commands, and it has none`);
  return {
    name,
    description: describe(data),
    kind: kind as RoleKind,
    tools,
    tier,
    effort: effort as EffortLevel | null,
    domains: list(data.domains),
    skills: list(data.skills),
    // A plugin's role uses its own plugin's skills and tools unless it says otherwise.
    plugins: data.plugins === undefined && at?.layer === "plugin" ? [name.slice(0, name.indexOf(":"))] : list(data.plugins),
    mcp: list(data.mcp),
    services: list(data.services),
    readOnly: String(data.read_only ?? "false") === "true",
    commits: String(data.read_only ?? "false") !== "true" && String(data.commits ?? "true") !== "false",
    configures: list(data.configures),
    persona: String(data.persona ?? "false") === "true",
    budget: Number(data.budget ?? 8000),
    body: body.trim(),
    variant: variant ?? null,
    script,
    exits: exitsOf(name, data.exits, Boolean(script)),
  };
}

/** A script role's commands, from its body: the first fenced block if it has one, else the whole body. */
export function scriptLines(body: string): string[] {
  const fenced = /```[\w-]*\n([\s\S]*?)```/.exec(body);
  const text = (fenced ? (fenced[1] as string) : body).replace(/\s*\\\n\s*/g, " ");
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

export const listRoles = (home: Home) => listLayered(home, "roles", { ext: ".md" }).map((r) => r.name);
