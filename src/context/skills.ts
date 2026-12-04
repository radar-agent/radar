// Skills loaded on demand: `radar skill <name>` prints one and records that it was loaded (`skill_loaded`), the same on
// every harness, so how often each skill is used can be measured (`radar skill stats`) and a skill nobody loads can be
// fixed or dropped. A role's prompt lists its skills (src/context/compile.ts, skillsSection), and carries them whole
// only while they're small: past that, the agent loads what applies.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import { roleStarts, skillLoads } from "../data/queries/skills.ts";
import type { Home } from "../lib/home.ts";
import { frontmatter, listLayered } from "../lib/layers.ts";

export type Skill = { name: string; description: string; path: string; body: string; files: string[] };

/** Every skill in the layers (yours over the app's), by name. */
export function listSkills(home: Home): Skill[] {
  return listLayered(home, "skills", { dirs: true }).flatMap((s) => {
    const file = join(s.path, "SKILL.md");
    if (!existsSync(file)) return [];
    const { data, body } = frontmatter(readFileSync(file, "utf8"));
    const files = readdirSync(s.path).filter((n) => n !== "SKILL.md" && !n.startsWith("."));
    return [{ name: String(data.name ?? s.name), description: String(data.description ?? ""), path: s.path, body: body.trim(), files }];
  });
}

export class SkillError extends Error {
  override name = "SkillError";
}

/** One skill, for an agent to follow: its instructions, and that it was loaded, by whom. */
export function loadSkill(db: Db, home: Home, name: string, by: { actor: Actor; role: string | null; ticket: string | null }): Skill {
  const all = listSkills(home);
  const s = all.find((x) => x.name === name);
  if (!s) throw new SkillError(`no skill ${name}. Skills: ${all.map((x) => x.name).join(", ")}`);
  event(db, by.actor, "skill_loaded", by.ticket, { skill: s.name, role: by.role });
  return s;
}

export type SkillStat = {
  skill: string;
  loads: number;
  /** Distinct agents that loaded it: a ticket's runs count once, a role's sessions without a ticket once each. */
  agents: number;
  last: number | null;
  /** Per role that has the skill: its loads, and its starts in the window (each could have loaded it). */
  roles: { role: string; loads: number; starts: number }[];
};

/** How often each skill was loaded since `since`, against how often the roles that list it started. `rolesOf`: each
 *  role's skills (to show a skill no one loaded, and the roles that could have). */
export function skillStats(db: Db, home: Home, since: number, rolesOf: Record<string, string[]>): SkillStat[] {
  const loads = skillLoads(db, since);
  const starts = new Map(roleStarts(db, since).map((r) => [r.role, r.starts]));
  return listSkills(home)
    .map((s) => {
      const mine = loads.filter((l) => l.skill === s.name);
      const holders = Object.entries(rolesOf)
        .filter(([, skills]) => skills.includes(s.name) || skills.includes("*"))
        .map(([role]) => role);
      const roles = [...new Set([...holders, ...mine.map((l) => l.role).filter(Boolean)])].map((role) => ({
        role,
        loads: mine.filter((l) => l.role === role).reduce((n, l) => n + l.loads, 0),
        starts: starts.get(role) ?? 0,
      }));
      return {
        skill: s.name,
        loads: mine.reduce((n, l) => n + l.loads, 0),
        agents: mine.reduce((n, l) => n + l.agents, 0),
        last: mine.length ? Math.max(...mine.map((l) => l.last)) : null,
        roles,
      };
    })
    .sort((a, b) => b.loads - a.loads || a.skill.localeCompare(b.skill));
}
