// Layered files: a project's `.radar/` (only once you've trusted it), then your home, then the folders modules find at
// run time (LAYER_SOURCES: installed plugins), then the defaults modules ship (DEFAULT_DIRS), then the app's defaults.
// The first that has the file wins, so overriding a default is putting a file of the same name in your home. Listing
// merges the layers by name (a name in a higher layer hides the same name below it). A found layer may name its
// entries with a prefix (`demo-video:narrate`), so two of them never claim the same name.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { APP_DEFAULTS, type Home } from "./home.ts";
import { point } from "./modules.ts";

/** Where a skill, role or plugin came from, as people read it: one that ships with Radar (`built-in`), one the person
 *  wrote or added (`yours`, `added`), one Radar wrote itself (`made by Radar`), or a trusted repo's (`this repo's`). */
export type Origin = "built-in" | "yours" | "added" | "made by Radar" | "this repo's";

/** One layer for one kind of file. `prefix`: the entries' namespace (`<prefix>:<name>`), for a found layer that has one;
 *  `only`: the entries it holds, when its folder also holds other things; `origin`: a found layer's (its plugin's). */
export type Layer = {
  name: "project" | "home" | "plugin" | "module" | "app";
  dir: string;
  prefix?: string;
  only?: string[];
  origin?: Origin;
};

/** A folder a module finds at run time (an installed plugin's): the kinds of file it holds and the folder each is in,
 *  under `dir` (`{ skills: "skills", roles: "agents" }`); `prefix`, `only` and `origin` are Layer's. */
export type FoundLayer = { dir: string; kinds: Record<string, string>; prefix?: string; only?: string[]; origin?: Origin };

/** A layer's origin: the app's and modules' are built in, a found layer says its own, a project's is the repo's. The
 *  home layer's is `yours`; who wrote a file there (the person, or Radar) is in the event log, not the folder. */
export const layerOrigin = (l: Pick<Layer, "name" | "origin">): Origin =>
  l.origin ??
  (l.name === "app" || l.name === "module" ? "built-in" : l.name === "project" ? "this repo's" : l.name === "plugin" ? "added" : "yours");

/** Folders found at run time, each a layer under your home and over the modules' defaults: installed plugins. */
export const LAYER_SOURCES = point<(home: Home) => FoundLayer[]>("layer-sources");

/** Folders of defaults a module ships, laid out like the app's (`roles/`, `skills/`…): its own roles and skills,
 *  under the person's and over the app's. */
export const DEFAULT_DIRS = point<string>("default-dirs");

/** The layers for one kind of file (e.g. "roles", "skills", "styles"), highest first. */
export function layers(home: Home, kind: string, projectDir?: string | null): Layer[] {
  const homeDir = (home as unknown as Record<string, string>)[kind] ?? join(home.root, kind);
  const out: Layer[] = [];
  if (projectDir && existsSync(join(projectDir, ".radar", "trusted"))) out.push({ name: "project", dir: join(projectDir, ".radar", kind) });
  out.push({ name: "home", dir: homeDir });
  for (const source of LAYER_SOURCES.list()) {
    let found: FoundLayer[] = [];
    try {
      found = source(home);
    } catch {}
    for (const f of found) {
      const sub = f.kinds[kind];
      if (sub === undefined) continue;
      out.push({
        name: "plugin",
        dir: join(f.dir, sub),
        ...(f.prefix ? { prefix: f.prefix } : {}),
        ...(f.only ? { only: f.only } : {}),
        ...(f.origin ? { origin: f.origin } : {}),
      });
    }
  }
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
): { path: string; layer: Layer["name"]; origin: Origin } | null {
  for (const l of layers(home, kind, projectDir)) {
    const inLayer = relIn(l, rel);
    if (inLayer === null) continue;
    const p = join(l.dir, inLayer);
    if (existsSync(p)) return { path: p, layer: l.name, origin: layerOrigin(l) };
  }
  return null;
}

/** `rel` as it is inside layer `l`, or null when `l` can't hold it: a prefixed layer holds only `<prefix>:…` names
 *  (your home holds any name, so your copy of a plugin's file overrides it as for a built-in one). */
function relIn(l: Layer, rel: string): string | null {
  if (l.prefix && !rel.startsWith(`${l.prefix}:`)) return null;
  const inner = l.prefix ? rel.slice(l.prefix.length + 1) : rel;
  if (l.only && !l.only.includes(inner.split("/")[0] as string)) return null;
  return inner;
}

/** The path of `rel` in the highest layer below your home that has it (a plugin's, a module's, the app's): what removing
 *  your copy puts back. Null when only you (or a project) have it. */
export function shippedFile(home: Home, kind: string, rel: string): { path: string; layer: Layer["name"] } | null {
  for (const l of layers(home, kind)) {
    if (l.name === "home" || l.name === "project") continue;
    const inLayer = relIn(l, rel);
    if (inLayer !== null && existsSync(join(l.dir, inLayer))) return { path: join(l.dir, inLayer), layer: l.name };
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
  const seen = new Map<string, { name: string; path: string; layer: Layer["name"]; origin: Origin }>();
  for (const l of layers(home, kind, o.projectDir)) {
    if (!existsSync(l.dir)) continue;
    for (const n of readdirSync(l.dir)) {
      if (n.startsWith(".")) continue;
      const p = join(l.dir, n);
      const isDir = statSync(p).isDirectory();
      if (o.dirs ? !isDir : isDir) continue;
      if (o.ext && !n.endsWith(o.ext)) continue;
      if (l.only && !l.only.includes(n)) continue;
      const bare = o.ext ? n.slice(0, -o.ext.length) : n;
      const name = l.prefix ? `${l.prefix}:${bare}` : bare;
      if (!seen.has(name)) seen.set(name, { name, path: p, layer: l.name, origin: layerOrigin(l) });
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
  const lines = (m[1] as string).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i] as string);
    if (!kv) continue;
    const [, k, raw] = kv as unknown as [string, string, string];
    const v = raw.trim();
    // The indented lines under a key: a block (`description: >` folds them, `|` keeps their breaks), a plain value
    // carried on, or a nested map (`metadata:`), which this reader leaves out.
    const under: string[] = [];
    while (i + 1 < lines.length && /^(\s+\S|\s*$)/.test(lines[i + 1] as string) && (lines[i + 1] as string).trim() !== "---")
      under.push(lines[++i] as string);
    while (under.length && !(under.at(-1) as string).trim()) under.pop();
    if (/^[|>][+-]?$/.test(v)) {
      const text = under.map((l) => l.trim());
      data[k] = v.startsWith("|") ? text.join("\n") : text.join(" ").replace(/\s+/g, " ").trim();
      continue;
    }
    if (!v) {
      const items = under.map((l) => /^\s+-\s+(.*)$/.exec(l)?.[1]);
      if (under.length && items.every(Boolean)) data[k] = items.map((x) => (x as string).trim().replace(/^["']|["']$/g, ""));
      else if (!under.length) data[k] = "";
      continue;
    }
    if (under.length && !under.some((l) => /^\s+[\w-]+:\s/.test(l) || /^\s+-\s/.test(l))) {
      data[k] = [v, ...under.map((l) => l.trim())].join(" ").replace(/^["']|["']$/g, "");
      continue;
    }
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
