// Skills for a run on a worker machine. The hub compiles the run's prompt, whose skills index names each skill by the
// hub's own path, which doesn't exist on the worker machine. So the hub sends the role's skill folders with the run,
// and the worker machine writes them into its own home and points the prompt there.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { roleSkills } from "../context/compile.ts";
import type { Home } from "../lib/home.ts";
import type { Role } from "../roles/roles.ts";

/** One skill folder as the hub has it: its name, its path on the hub, and its files by path within it. */
export type ShippedSkill = { name: string; from: string; files: Record<string, string> };

const FILE_MAX = 256 * 1024; // a skill is instructions, not data: anything bigger stays on the hub
const FOLDER_MAX = 1024 * 1024;

/** The role's skill folders, for a run on a worker machine. */
export function packSkills(home: Home, role: Pick<Role, "skills"> & { plugins?: string[] }): ShippedSkill[] {
  return roleSkills(home, role).map((s) => {
    const files: Record<string, string> = {};
    let total = 0;
    const walk = (dir: string) => {
      for (const n of readdirSync(dir).sort()) {
        if (n.startsWith(".")) continue;
        const p = join(dir, n);
        const st = statSync(p);
        if (st.isDirectory()) walk(p);
        else if (st.isFile() && st.size <= FILE_MAX && total + st.size <= FOLDER_MAX) {
          files[relative(s.path, p).split(sep).join("/")] = readFileSync(p, "utf8");
          total += st.size;
        }
      }
    };
    if (existsSync(s.path)) walk(s.path);
    return { name: s.name, from: s.path, files };
  });
}

/** Writes the hub's skill folders into this machine's home, and returns `text` (the run's prompt) with each hub path
 *  replaced by where the skill now is here. A name or file path that would leave the skills folder is skipped. */
export function unpackSkills(home: Home, skills: ShippedSkill[], ...texts: string[]): string[] {
  let out = texts;
  for (const s of skills) {
    if (!/^[\w.-]+(:[\w.-]+)?$/.test(s.name) || s.name.startsWith(".")) continue;
    // A plugin's skill (`demo-video:narrate`) gets a folder of its own name with the colon spelled out.
    const dest = join(home.skills, s.name.replace(":", "--"));
    for (const [rel, body] of Object.entries(s.files)) {
      const p = normalize(join(dest, rel));
      if (isAbsolute(rel) || !p.startsWith(dest + sep)) continue;
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, body);
    }
    out = out.map((t) => t.split(s.from).join(dest));
  }
  return out;
}
