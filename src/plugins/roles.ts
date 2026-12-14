// What a role uses from plugins, and whether each is ready: its plugins (all their skills, servers and commands) and the
// plugin skills it names one by one. Read by `radar role show` (ROLE_NOTES), the lead's briefing and route choice.
import type { Db } from "../data/db.ts";
import type { Ability } from "../harness/harness.ts";
import { loadConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { loadRole, type Role } from "../roles/roles.ts";
import { checkCtx } from "./context.ts";
import { needsOf } from "./manifest.ts";
import { listPlugins, type Plugin } from "./plugins.ts";
import { type CheckCtx, checkPlugin, type SkillCheck, type Status, worst } from "./requirements.ts";

/** A role's tool each ability also needs: a harness with artifacts gives them only to a role that has the tool. */
const ABILITY_TOOL: Partial<Record<Ability, Role["tools"][number]>> = { artifacts: "artifacts", web: "web" };

/** The plugin a skill comes from, and its own name there; null for a skill no plugin has. */
export function skillOwner(plugins: Plugin[], skill: string): { plugin: Plugin; local: string } | null {
  for (const p of plugins) {
    const s = p.skills.find((x) => x.name === skill);
    if (s) return { plugin: p, local: s.local };
  }
  return null;
}

export type RoleUse = {
  /** Each plugin the role names, and each plugin skill it names, with whether it's ready and why not. */
  items: { name: string; kind: "plugin" | "skill"; status: Status; why: string[] }[];
  status: Status;
};

/** Whether what `role` uses from plugins is ready where `ctx` says it runs. */
export function roleUse(ctx: CheckCtx, home: Home, role: Pick<Role, "name" | "skills" | "plugins" | "tools">): RoleUse {
  const plugins = listPlugins(home);
  const items: RoleUse["items"] = [];
  const checks = new Map<string, ReturnType<typeof checkPlugin>>();
  const checkOf = (p: Plugin) => {
    if (!checks.has(p.name)) checks.set(p.name, checkPlugin(ctx, p));
    return checks.get(p.name) as ReturnType<typeof checkPlugin>;
  };
  const why = (p: Plugin, s: SkillCheck | null): string[] => {
    const r = checkOf(p);
    const fs = [...r.findings, ...(s?.findings ?? [])].filter((f) => f.status !== "ready");
    const out = [...new Set(fs.map((f) => `${f.what}${f.fix ? ` (${f.fix})` : ""}`))];
    const harness = s ? needsOf(p.manifest.radar, p.skills.find((x) => x.name === s.name)?.local).harness : p.manifest.radar.harness;
    for (const a of harness ?? []) {
      const tool = ABILITY_TOOL[a];
      if (tool && !role.tools.includes(tool))
        out.push(`needs the ${tool} tool, which ${role.name} doesn't have (radar role set ${role.name} --tools …)`);
    }
    return out;
  };
  for (const name of role.plugins) {
    const p = plugins.find((x) => x.name === name);
    if (!p) {
      items.push({ name, kind: "plugin", status: "unavailable", why: ["isn't installed (radar plugin add …)"] });
      continue;
    }
    const w = why(p, null).concat(checkOf(p).skills.flatMap((s) => why(p, s)));
    items.push({
      name,
      kind: "plugin",
      status: w.length ? worst([checkOf(p).status, "installable"]) : checkOf(p).status,
      why: [...new Set(w)],
    });
  }
  for (const name of role.skills) {
    const owner = skillOwner(plugins, name);
    if (!owner || role.plugins.includes(owner.plugin.name)) continue;
    const s = checkOf(owner.plugin).skills.find((x) => x.name === name) ?? null;
    const w = why(owner.plugin, s);
    items.push({ name, kind: "skill", status: w.length ? worst([s?.status ?? "ready", "installable"]) : (s?.status ?? "ready"), why: w });
  }
  // A missing tool can't be installed: it's the person's to grant, so it makes the item unavailable.
  for (const i of items) if (i.why.some((w) => w.includes("doesn't have"))) i.status = "unavailable";
  return { items, status: worst(items.map((i) => i.status)) };
}

/** `radar role show`'s line about plugins, or null for a role that uses none. */
export function roleNote(c: { db: Db; home: Home }, name: string): string | null {
  let role: Role;
  try {
    role = loadRole(c.home, name);
  } catch {
    return null;
  }
  const u = roleUse(checkCtx({ ...c, cfg: loadConfig(c.home) }), c.home, role);
  if (!u.items.length) return null;
  const plugin = (n: string) => (u.items.find((i) => i.name === n)?.kind === "plugin" ? n : n.slice(0, n.indexOf(":")) || n);
  const words = (i: RoleUse["items"][number]) =>
    i.status === "ready"
      ? "ready"
      : i.status === "installable"
        ? `installable (radar plugin check ${plugin(i.name)})`
        : `unavailable: ${i.why.filter((w) => !/into its data folder|with your OK/.test(w)).join("; ") || i.why.join("; ")}`;
  return `From plugins: ${u.items.map((i) => `${i.name} ${words(i)}`).join(" · ")}`;
}
