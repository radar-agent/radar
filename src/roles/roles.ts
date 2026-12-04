// Roles: what kind of agent a job gets. A role is a small markdown file (defaults/roles/<name>.md, overridable in your
// home) whose frontmatter describes it (description: what it's for, what it's best at and its limits, which the lead
// reads to assign work), whether the lead may put it
// on a ticket (kind: worker) or Radar runs it itself (system), which tools it may use, which model tier runs it, which
// rule domains apply to it, which skills it can see and how big its starting context may be; its body is the role's
// prompt, kept short. Creating and editing them: src/roles/edit.ts.

import { TOOLS, type Tool } from "../harness/harness.ts";
import type { Tier } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { frontmatter, listLayered, readLayered } from "../lib/layers.ts";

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
  /** Rule domains that apply (code, comms, docs, process…). */
  domains: string[];
  /** Skills the role can see (names); [] for none, ["*"] for all. */
  skills: string[];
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
};

export class RoleError extends Error {
  override name = "RoleError";
}

const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? v.split(",").map((s) => s.trim()) : [];

/** The role's description. A file from before the two were one field may still have a `use_for` line: it's read as
 * the rest of the description, and the next edit of the role writes them as one (src/roles/edit.ts). */
export const describe = (data: Record<string, unknown>): string =>
  [data.description, data.use_for]
    .map((v) => String(v ?? "").trim())
    .filter(Boolean)
    .join(" ");

export function loadRole(home: Home, name: string): Role {
  const text = readLayered(home, "roles", `${name}.md`);
  if (text === null) throw new RoleError(`no role ${name} (defaults/roles/${name}.md or ${home.roles}/${name}.md)`);
  const { data, body } = frontmatter(text);
  const tools = list(data.tools) as Tool[];
  for (const t of tools) if (!TOOLS.includes(t)) throw new RoleError(`role ${name}: unknown tool ${t} (${TOOLS.join(", ")})`);
  const tier = String(data.tier ?? "frontier");
  if (tier !== "frontier" && tier !== "small") throw new RoleError(`role ${name}: tier is frontier or small`);
  const kind = String(data.kind ?? "worker");
  if (!ROLE_KINDS.includes(kind as RoleKind)) throw new RoleError(`role ${name}: kind is ${ROLE_KINDS.join(" or ")}`);
  return {
    name,
    description: describe(data),
    kind: kind as RoleKind,
    tools,
    tier,
    domains: list(data.domains),
    skills: list(data.skills),
    readOnly: String(data.read_only ?? "false") === "true",
    commits: String(data.read_only ?? "false") !== "true" && String(data.commits ?? "true") !== "false",
    configures: list(data.configures),
    persona: String(data.persona ?? "false") === "true",
    budget: Number(data.budget ?? 8000),
    body: body.trim(),
  };
}

export const listRoles = (home: Home) => listLayered(home, "roles", { ext: ".md" }).map((r) => r.name);
