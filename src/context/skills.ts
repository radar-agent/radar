// Skills loaded on demand: `radar skill <name>` prints one and records that it was loaded (`skill_loaded`), the same on
// every harness, so how often each skill is used can be measured (`radar skill stats`) and a skill nobody loads can be
// fixed or dropped. A role's prompt lists its skills (src/context/compile.ts, skillsSection), and carries them whole
// only while they're small: past that, the agent loads what applies.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import { roleStarts, skillCreators, skillLoads } from "../data/queries/skills.ts";
import type { Home } from "../lib/home.ts";
import { frontmatter, listLayered, type Origin } from "../lib/layers.ts";

/** `origin`: where it came from, by its layer (src/lib/layers.ts); `skillOrigins` tells yours from Radar's. */
export type Skill = { name: string; description: string; path: string; body: string; files: string[]; origin: Origin };

/** Every skill in the layers (yours over the app's), by name: its folder's, with its plugin's in front for a plugin's
 *  (`demo-video:demo-video`), whatever its SKILL.md says (Agent Skills has the two agree). */
export function listSkills(home: Home): Skill[] {
  return listLayered(home, "skills", { dirs: true }).flatMap((s) => {
    const file = join(s.path, "SKILL.md");
    if (!existsSync(file)) return [];
    const { data, body } = frontmatter(readFileSync(file, "utf8"));
    const files = readdirSync(s.path).filter((n) => n !== "SKILL.md" && !n.startsWith("."));
    return [{ name: s.name, description: String(data.description ?? ""), path: s.path, body: body.trim(), files, origin: s.origin }];
  });
}

/** Skills with their origin as people read it: a skill in your home that Radar (the lead) created is `made by Radar`;
 *  one you created, or put in the folder yourself, is `yours`. Your copy of a built-in skill is yours too. */
export function skillOrigins(db: Db, home: Home): Skill[] {
  const byRadar = new Set(
    skillCreators(db)
      .filter((c) => isLeadActor(c.actor))
      .map((c) => c.skill),
  );
  return listSkills(home).map((s) => (s.origin === "yours" && byRadar.has(s.name) ? { ...s, origin: "made by Radar" } : s));
}

/** The lead, attended (`human:x via lead`) or not: what it writes is Radar's, not the person's. */
const isLeadActor = (a: string) => a === "agent:lead" || a.endsWith(" via lead");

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

export type SkillPatch = { description?: string; body?: string; append?: string };
const SKILL_NAME = /^[a-z][a-z0-9-]{1,40}$/;
const PLUGIN_SKILL_NAME = /^(?:[a-z0-9][a-z0-9-]*:)?[a-z0-9][a-z0-9-]{1,40}$/;

/** Writes a skill of yours (~/.radar/skills/<name>/SKILL.md), new or changed; a built-in one gets your copy, which
 * overrides it. The person and the lead write skills (as they write roles' prompts); no other agent does, since every
 * role that lists a skill follows it. The text it replaced is in the event (`skill_changed`). */
export function writeSkill(db: Db, home: Home, actor: Actor, name: string, p: SkillPatch, o: { create: boolean }): Skill {
  const a = String(actor);
  if (a.startsWith("agent:") && a !== "agent:lead")
    throw new SkillError("skills are written by your lead (today, Radar) or the person: say what should change in your handoff");
  // Your copy of a plugin's skill keeps its name (`demo-video:narrate`); a new skill of yours has no plugin.
  if (!(o.create ? SKILL_NAME : PLUGIN_SKILL_NAME).test(name))
    throw new SkillError("a skill's name is lowercase letters, digits and dashes, 2 to 41 characters");
  const cur = listSkills(home).find((x) => x.name === name);
  if (o.create && cur) throw new SkillError(`there's already a skill ${name} (radar skill set ${name} … to change it)`);
  if (!o.create && !cur) throw new SkillError(`no skill ${name} (radar skill new ${name} --description "…" --body "…")`);
  const description = (p.description ?? cur?.description ?? "").replace(/\s*\n\s*/g, " ").trim();
  const body = [p.body ?? cur?.body ?? "", p.append ?? ""]
    .map((x) => x.trim())
    .filter(Boolean)
    .join("\n\n");
  if (!description)
    throw new SkillError(
      'a skill needs a description: what it covers and when to load it, which is how agents choose it (--description "…")',
    );
  if (!body) throw new SkillError('a skill needs instructions (--body "…")');
  const dir = join(home.skills, name);
  const file = join(dir, "SKILL.md");
  const previous = existsSync(file) ? readFileSync(file, "utf8") : null;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
  event(db, actor, "skill_changed", null, { skill: name, previous, created: !cur });
  return listSkills(home).find((x) => x.name === name) as Skill;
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
