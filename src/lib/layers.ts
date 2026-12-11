// Layered files: a project's `.radar/` (only once you've trusted it), then your home, then the defaults modules ship
// (DEFAULT_DIRS), then the app's defaults. The
// first that has the file wins, so overriding a default is putting a file of the same name in your home. Listing
// merges the layers by name (a name in a higher layer hides the same name below it).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { APP_DEFAULTS, type Home } from "./home.ts";
import { point } from "./modules.ts";

export type Layer = { name: "project" | "home" | "module" | "app"; dir: string };

/** Folders of defaults a module ships, laid out like the app's (`roles/`, `skills/`…): its own roles and skills,
 *  under the person's and over the app's. */
export const DEFAULT_DIRS = point<string>("default-dirs");

/** The layers for one kind of file (e.g. "roles", "skills", "styles"), highest first. */
export function layers(home: Home, kind: string, projectDir?: string | null): Layer[] {
  const homeDir = (home as unknown as Record<string, string>)[kind] ?? join(home.root, kind);
  const out: Layer[] = [];
  if (projectDir && existsSync(join(projectDir, ".radar", "trusted"))) out.push({ name: "project", dir: join(projectDir, ".radar", kind) });
  out.push({ name: "home", dir: homeDir });
  for (const d of DEFAULT_DIRS.list()) out.push({ name: "module", dir: join(d, kind) });
  out.push({ name: "app", dir: join(APP_DEFAULTS, kind) });
  return out;
}

/** The path of `rel` in the highest layer that has it, and which layer that was; null when none does. */
export function resolveFile(
  home: Home,
  kind: string,
  rel: string,
  projectDir?: string | null,
): { path: string; layer: Layer["name"] } | null {
  for (const l of layers(home, kind, projectDir)) {
    const p = join(l.dir, rel);
    if (existsSync(p)) return { path: p, layer: l.name };
  }
  return null;
}

export function readLayered(home: Home, kind: string, rel: string, projectDir?: string | null): string | null {
  const r = resolveFile(home, kind, rel, projectDir);
  return r ? readFileSync(r.path, "utf8") : null;
}

/** Every entry name across the layers, each resolved to its highest layer. `dirs` lists directories (skills), else
 * files (roles, styles). */
export function listLayered(home: Home, kind: string, o: { dirs?: boolean; ext?: string; projectDir?: string | null } = {}) {
  const seen = new Map<string, { name: string; path: string; layer: Layer["name"] }>();
  for (const l of layers(home, kind, o.projectDir)) {
    if (!existsSync(l.dir)) continue;
    for (const n of readdirSync(l.dir)) {
      if (n.startsWith(".")) continue;
      const p = join(l.dir, n);
      const isDir = statSync(p).isDirectory();
      if (o.dirs ? !isDir : isDir) continue;
      if (o.ext && !n.endsWith(o.ext)) continue;
      const name = o.ext ? n.slice(0, -o.ext.length) : n;
      if (!seen.has(name)) seen.set(name, { name, path: p, layer: l.name });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Splits `---\nyaml-ish\n---\nbody`. The frontmatter is a flat `key: value` block with `[a, b]` lists, enough for
 * role and skill files; anything richer belongs in the database. */
export function frontmatter(text: string): { data: Record<string, string | string[] | number>; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string | string[] | number> = {};
  for (const line of (m[1] as string).split("\n")) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, k, raw] = kv as unknown as [string, string, string];
    const v = raw.trim();
    if (v.startsWith("[") && v.endsWith("]"))
      data[k] = v
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    else if (/^\d+$/.test(v)) data[k] = Number(v);
    else data[k] = v.replace(/^["']|["']$/g, "");
  }
  return { data, body: m[2] as string };
}
