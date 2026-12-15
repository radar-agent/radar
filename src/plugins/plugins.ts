// Plugins: the built-in ones that ship with Radar (defaults/plugins/), and yours, each a folder in ~/.radar/plugins/, laid out as Claude Code's (`.claude-plugin/plugin.json`,
// `skills/<name>/SKILL.md`, `agents/`, `.mcp.json`, `bin/`) or Codex's (`.codex-plugin/plugin.json`), or a bare skill (a
// folder with only its SKILL.md: a plugin of one). What a plugin keeps between runs (installed packages, downloads,
// caches) is in ~/.radar/plugins-data/<name>/, which an update leaves alone, so nothing is ever written into a built-in
// plugin's folder. One of yours with a built-in's name overrides it. Nothing here writes: this reads.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, normalize, relative, sep } from "node:path";
import { APP_DEFAULTS, type Home } from "../lib/home.ts";
import { type FoundLayer, frontmatter, type Origin } from "../lib/layers.ts";
import { CATEGORIES, IMAGE_TYPES, type Manifest, type Problem, readManifest, skillProblems } from "./manifest.ts";

/** Where your plugins are: added, dropped in, or made by Radar. */
export const pluginsDir = (home: Home) => join(home.root, "plugins");

let builtIn = join(APP_DEFAULTS, "plugins");
/** Where the plugins that ship with Radar are. */
export const builtInDir = () => builtIn;
/** For tests: read built-in plugins from `dir`, or from Radar's own again (null). */
export const setBuiltInDir = (dir: string | null) => void (builtIn = dir ?? join(APP_DEFAULTS, "plugins"));

/** Which of your plugins Radar made (`made by Radar`): kept beside them, since a plugin's own files can say anything. */
export const originsFile = (home: Home) => join(pluginsDir(home), ".origins.json");
function recordedOrigins(home: Home): Record<string, Origin> {
  try {
    return JSON.parse(readFileSync(originsFile(home), "utf8")) as Record<string, Origin>;
  } catch {
    return {};
  }
}
/** Which plugins are switched off: kept beside your plugins, so a built-in one can be off too. */
export const offFile = (home: Home) => join(pluginsDir(home), ".off.json");
export function pluginsOff(home: Home): Set<string> {
  try {
    const v = JSON.parse(readFileSync(offFile(home), "utf8")) as unknown;
    return new Set(Array.isArray(v) ? v.map(String) : []);
  } catch {
    return new Set();
  }
}
/** Where each plugin keeps what it installs and makes: `${CLAUDE_PLUGIN_DATA}`. */
export const dataRoot = (home: Home) => join(home.root, "plugins-data");
export const dataDir = (home: Home, name: string) => join(dataRoot(home), name);

export type PluginSkill = {
  /** What roles and tickets call it: `<plugin>:<skill>`, or the plugin's own name for a plugin of one. */
  name: string;
  /** Its folder's name in the plugin. */
  local: string;
  dir: string;
  description: string;
  /** Its SKILL.md's free-text requirements (Agent Skills' `compatibility`), shown, never checked. */
  compatibility: string | null;
};

/** An MCP server a plugin brings, named as Claude Code names a plugin's (`plugin_<plugin>_<server>`), so a skill that
 *  calls its tools by name works the same in both. */
export type PluginServer = { name: string; local: string; def: Record<string, unknown> };

export type Plugin = {
  name: string;
  /** Its folder: in ~/.radar/plugins/, or in Radar's built-in plugins. */
  root: string;
  /** `built-in` (ships with Radar), `added` (you added it, or put its folder in), or `made by Radar`. */
  origin: Origin;
  /** One of yours named as a built-in one, which it replaces. */
  overrides: boolean;
  /** Switched on. One that's off stays where it is, but nothing of it is used: its skills, roles, MCP servers,
   *  commands and jobs are left out until it's on again. */
  enabled: boolean;
  kind: "plugin" | "skill";
  format: "claude" | "codex" | null;
  manifest: Manifest;
  version: string | null;
  description: string;
  skills: PluginSkill[];
  /** Its roles (Claude Code's `agents/*.md`), each `<plugin>:<agent>`. */
  roles: { name: string; file: string }[];
  servers: PluginServer[];
  /** The commands in its `bin/`, put on the agent's PATH. */
  bin: string[];
  /** Its `commands/*.md` (Claude Code's slash commands): listed, not yet read as skills. */
  commands: string[];
  /** Whether it has hooks, which Radar never installs: every tool call goes through Radar's own. */
  hooks: boolean;
  problems: Problem[];
};

const MANIFESTS: { format: "claude" | "codex"; path: string }[] = [
  { format: "claude", path: join(".claude-plugin", "plugin.json") },
  { format: "codex", path: join(".codex-plugin", "plugin.json") },
];

const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
const list = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** A path a manifest gives, inside the plugin, or null for one that leaves it. */
export function inside(root: string, rel: string): string | null {
  const p = normalize(join(root, rel));
  return p === root || p.startsWith(root + sep) ? p : null;
}

/** What's wrong with how it lists itself: a picture it names that isn't there, or a category Radar doesn't sort by. */
function listingProblems(root: string, m: Manifest, where: string): Problem[] {
  const out: Problem[] = [];
  const r = m.radar;
  for (const [key, rel] of [["icon", r.icon], ...(r.screenshots ?? []).map((s) => ["screenshots", s] as const)] as const) {
    if (!rel) continue;
    const at = inside(root, rel);
    if (!at || !existsSync(at)) out.push({ level: "warning", where, says: `metadata.radar.${key}: ${rel} isn't in the plugin` });
    else if (!IMAGE_TYPES.some((t) => rel.toLowerCase().endsWith(t)))
      out.push({ level: "warning", where, says: `metadata.radar.${key}: ${rel} isn't a picture (${IMAGE_TYPES.join(", ")})` });
  }
  if (r.category && !(CATEGORIES as readonly string[]).includes(r.category))
    out.push({ level: "warning", where, says: `metadata.radar.category: ${r.category} isn't one of ${CATEGORIES.join(", ")}` });
  return out;
}

/** Reads the plugin in `root`, or null for a folder that's neither a plugin nor a skill. */
export function readPlugin(home: Home, root: string, origin: Origin = "added"): Plugin | null {
  const folder = basename(root);
  const found = MANIFESTS.find((m) => existsSync(join(root, m.path)));
  const bare = !found && existsSync(join(root, "SKILL.md"));
  if (!found && !bare && !isDir(join(root, "skills")) && !isDir(join(root, "agents"))) return null;
  const where = found ? relative(home.root, join(root, found.path)) : relative(home.root, root);
  const manifest = readManifest(found ? read(join(root, found.path)) : null, where, folder);
  const name = manifest.json.name;
  const problems = [...manifest.problems];
  if (found && name !== folder)
    problems.push({ level: "warning", where, says: `its folder is ${folder} but it's called ${name}: Radar calls it ${name}` });

  const skills: PluginSkill[] = [];
  const skillAt = (dir: string, local: string, full: string) => {
    const file = join(dir, "SKILL.md");
    const text = readFileSync(file, "utf8");
    const fm = frontmatter(text);
    const has = /^---\n/.test(text);
    problems.push(...skillProblems(fm.data, local, relative(home.root, file), has));
    skills.push({
      name: full,
      local,
      dir,
      description: String(fm.data.description ?? "").trim(),
      compatibility: fm.data.compatibility ? String(fm.data.compatibility) : null,
    });
  };
  if (bare) skillAt(root, folder, folder);
  else {
    for (const rel of ["skills", ...list(manifest.json.skills)]) {
      const dir = inside(root, rel);
      if (!dir) {
        problems.push({ level: "error", where, says: `skills path ${rel} is outside the plugin` });
        continue;
      }
      if (!isDir(dir)) continue;
      // A path may name one skill's folder as well as a folder of skills.
      if (existsSync(join(dir, "SKILL.md"))) {
        if (!skills.some((s) => s.dir === dir)) skillAt(dir, basename(dir), `${name}:${basename(dir)}`);
        continue;
      }
      for (const n of readdirSync(dir).sort()) {
        const d = join(dir, n);
        if (n.startsWith(".") || !isDir(d) || !existsSync(join(d, "SKILL.md")) || skills.some((s) => s.dir === d)) continue;
        skillAt(d, n, `${name}:${n}`);
      }
    }
  }

  const roles: Plugin["roles"] = [];
  for (const rel of bare ? [] : ["agents", ...list(manifest.json.agents)]) {
    const dir = inside(root, rel);
    if (!dir || !isDir(dir)) continue;
    for (const n of readdirSync(dir).sort())
      if (n.endsWith(".md") && !roles.some((r) => r.file === join(dir, n)))
        roles.push({ name: `${name}:${n.slice(0, -3)}`, file: join(dir, n) });
  }

  const servers = bare ? [] : mcpServers(root, name, manifest, problems, where);
  problems.push(...listingProblems(root, manifest, where));
  const binDir = join(root, "bin");
  const bin = isDir(binDir) ? readdirSync(binDir).filter((n) => !n.startsWith(".") && !isDir(join(binDir, n))) : [];
  const commands: string[] = [];
  for (const rel of bare ? [] : ["commands", ...list(manifest.json.commands)]) {
    const dir = inside(root, rel);
    if (dir && isDir(dir)) for (const n of readdirSync(dir)) if (n.endsWith(".md")) commands.push(n.slice(0, -3));
  }
  const hooks = !bare && (manifest.json.hooks !== undefined || existsSync(join(root, "hooks", "hooks.json")));
  if (hooks)
    problems.push({ level: "warning", where, says: "has hooks, which Radar never installs: every tool call goes through Radar's own" });
  if (commands.length)
    problems.push({ level: "warning", where, says: `its commands (${commands.join(", ")}) aren't read yet: make each a skill to use it` });
  if (!bare && !skills.length && !roles.length && !servers.length && !bin.length)
    problems.push({ level: "warning", where, says: "has no skills, roles, MCP servers or bin/ commands: nothing to use" });

  return {
    name,
    root,
    origin,
    overrides: false,
    enabled: true,
    kind: bare ? "skill" : "plugin",
    format: found?.format ?? null,
    manifest,
    version: manifest.json.version ?? null,
    description: manifest.json.description ?? skills[0]?.description ?? "",
    skills,
    roles,
    servers,
    bin,
    commands,
    hooks,
    problems,
  };
}

/** A plugin's MCP servers: `.mcp.json` at its root, or what its manifest's `mcpServers` gives (a path, or the servers). */
function mcpServers(root: string, plugin: string, m: Manifest, problems: Problem[], where: string): PluginServer[] {
  let raw: unknown = null;
  const given = m.json.mcpServers;
  const path = typeof given === "string" ? inside(root, given) : given ? null : join(root, ".mcp.json");
  if (typeof given === "object") raw = given;
  else if (path && existsSync(path)) {
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      problems.push({ level: "error", where: relative(root, path), says: `isn't JSON: ${(e as Error).message}` });
    }
  }
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as Record<string, unknown>;
  const defs = (obj.mcpServers && typeof obj.mcpServers === "object" ? obj.mcpServers : obj) as Record<string, unknown>;
  return Object.entries(defs).flatMap(([local, def]) => {
    if (!def || typeof def !== "object") {
      problems.push({ level: "error", where, says: `MCP server ${local} isn't an object` });
      return [];
    }
    return [{ name: `plugin_${plugin}_${local}`, local, def: def as Record<string, unknown> }];
  });
}

/** The plugins in use: every one that's switched on. */
export function listPlugins(home: Home): Plugin[] {
  return readAll(home).plugins.filter((p) => p.enabled);
}

/** Every plugin, on or off, by name: yours, then the built-in ones yours don't override. A folder that isn't one is
 *  passed over; a second plugin of yours with a name already taken is passed over too, and said (`duplicates`). */

export function readAll(home: Home): { plugins: Plugin[]; duplicates: { name: string; root: string }[] } {
  const plugins: Plugin[] = [];
  const duplicates: { name: string; root: string }[] = [];
  const origins = recordedOrigins(home);
  const off = pluginsOff(home);
  const folders = (dir: string) =>
    isDir(dir)
      ? readdirSync(dir)
          .sort()
          .filter((n) => !n.startsWith(".") && isDir(join(dir, n)))
          .map((n) => join(dir, n))
      : [];
  for (const root of folders(pluginsDir(home))) {
    const p = readPlugin(home, root, origins[basename(root)] === "made by Radar" ? "made by Radar" : "added");
    if (!p) continue;
    if (plugins.some((x) => x.name === p.name)) duplicates.push({ name: p.name, root });
    else plugins.push(p);
  }
  const yours = plugins.length;
  for (const root of folders(builtInDir())) {
    const p = readPlugin(home, root, "built-in");
    if (!p) continue;
    const mine = plugins.slice(0, yours).find((x) => x.name === p.name);
    if (mine) mine.overrides = true;
    else if (!plugins.some((x) => x.name === p.name)) plugins.push(p);
  }
  for (const p of plugins) p.enabled = !off.has(p.name);
  return { plugins, duplicates };
}

/** A plugin by name, on or off. */
export const findPlugin = (home: Home, name: string): Plugin | null => readAll(home).plugins.find((p) => p.name === name) ?? null;

/** The layers installed plugins add (src/lib/layers.ts): each plugin's skills and roles under its name, one layer per
 *  folder they're in (`skills/`, and any other its manifest names). A plugin of one is its skill, under its own name. */
export function pluginLayers(home: Home): FoundLayer[] {
  const sig = signature(home);
  const hit = layerCache.get(home.root);
  if (hit && hit.sig === sig) return hit.layers;
  const out: FoundLayer[] = [];
  const group = (paths: string[]) => {
    const by = new Map<string, string[]>();
    for (const p of paths) by.set(dirname(p), [...(by.get(dirname(p)) ?? []), basename(p)]);
    return by;
  };
  for (const p of listPlugins(home)) {
    const prefix = p.kind === "plugin" ? { prefix: p.name } : {};
    for (const [dir, only] of group(p.skills.map((s) => s.dir)))
      out.push({ dir, kinds: { skills: "." }, only, origin: p.origin, ...prefix });
    for (const [dir, only] of group(p.roles.map((r) => r.file)))
      out.push({ dir, kinds: { roles: "." }, only, origin: p.origin, ...prefix });
  }
  layerCache.set(home.root, { sig, layers: out });
  return out;
}

// Every role and skill lookup reads the layers (the hook does on each tool call), so they're kept until a folder they
// come from changes: the plugins folder, a plugin's own, or the folders its skills and roles are in.
const layerCache = new Map<string, { sig: string; layers: FoundLayer[] }>();
function signature(home: Home): string {
  const at = (p: string) => {
    try {
      return statSync(p).mtimeMs;
    } catch {
      return 0;
    }
  };
  const parts: string[] = [String(at(originsFile(home))), String(at(offFile(home)))];
  for (const dir of [pluginsDir(home), builtInDir()]) {
    if (!isDir(dir)) continue;
    parts.push(dir, String(at(dir)));
    for (const n of readdirSync(dir)) {
      const r = join(dir, n);
      parts.push(n, String(at(r)));
      for (const sub of ["skills", "agents", ...MANIFESTS.map((m) => m.path)]) parts.push(String(at(join(r, sub))));
    }
  }
  return parts.join("|");
}
