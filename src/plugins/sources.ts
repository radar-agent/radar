// Where plugins come from: a folder, a git URL (pinned to its commit), or an entry of a Claude Code or Codex
// marketplace. `add`, `update` and `remove` are the person's: a plugin's scripts run as them. Adding copies files and
// runs nothing; it reports what the plugin would run. An update is shown (what changed in its manifest and in what runs
// code) before it's applied. Everything is staged under ~/.radar/plugins/.staging/, and what a step leaves (a clone, a
// replaced or removed plugin, its data folder) goes to Radar's trash.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, normalize, relative, resolve, sep } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import { isPerson } from "../lib/actor.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";
import { deleteSecret, getMeta } from "../secrets/vault.ts";
import { secretName } from "./config.ts";
import * as settings from "./data/plugin-settings.ts";
import * as sources from "./data/plugin-sources.ts";
import { dataDir, findPlugin, offFile, originsFile, type Plugin, pluginsDir, pluginsOff, readPlugin } from "./plugins.ts";
import { forgetScopes } from "./scopes.ts";

export class SourceError extends Error {
  override name = "SourceError";
}

/** Where files come from: a folder on this machine, or a git repository at a ref, and the plugin's folder inside. */
export type Origin =
  | { kind: "folder"; path: string; subdir: string | null }
  | { kind: "git"; url: string; ref: string | null; subdir: string | null };

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();

/** Reads what `radar plugin add` was given: `github:org/repo[#ref]`, a git URL (`https://…`, `git@…`, `file://…`,
 *  `….git`, each with an optional `#ref`), or a folder. */
export function parseSource(spec: string, cwd = process.cwd()): Origin {
  const [base, ref] = spec.split("#", 2) as [string, string | undefined];
  const gh = /^github:([\w.-]+\/[\w.-]+?)(\.git)?$/.exec(base);
  if (gh) return { kind: "git", url: `https://github.com/${gh[1]}.git`, ref: ref || null, subdir: null };
  if (/^(https?|ssh|git|file):\/\//.test(base) || /^[\w.-]+@[\w.-]+:/.test(base) || /\.git$/.test(base))
    return { kind: "git", url: base, ref: ref || null, subdir: null };
  const path = resolve(cwd, base.replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
  if (!isDir(path)) throw new SourceError(`${spec} is neither a folder nor a git URL (github:org/repo, https://…, file://…)`);
  return { kind: "folder", path, subdir: null };
}

const staging = (home: Home) => join(pluginsDir(home), ".staging");

/** Moves `path` into Radar's trash, named for what it was. */
export function toTrash(home: Home, path: string, label: string): string | null {
  if (!existsSync(path)) return null;
  mkdirSync(home.trash, { recursive: true });
  const dest = join(home.trash, `plugin-${label}-${nowMs()}-${Math.random().toString(36).slice(2, 6)}`);
  renameSync(path, dest);
  return dest;
}

/** A folder inside `root`, or an error for one that leaves it. */
function inside(root: string, rel: string | null): string {
  if (!rel) return root;
  const p = normalize(join(root, rel));
  if (p !== root && !p.startsWith(root + sep)) throw new SourceError(`${rel} leaves the source`);
  if (!isDir(p)) throw new SourceError(`the source has no folder ${rel}`);
  return p;
}

/** Copies a plugin's files, leaving out what an install makes or git keeps. */
const copyPlugin = (from: string, to: string) =>
  cpSync(from, to, {
    recursive: true,
    filter: (src) => !/(^|[/\\])(\.git|node_modules|\.venv|__pycache__)$/.test(relative(from, src)),
  });

/** Fetches an origin into a new folder under staging: the repository (or folder) whole, and the commit a git one is
 *  at. The caller moves what it keeps and trashes the rest. */
function fetchOrigin(home: Home, o: Origin): { dir: string; sha: string | null } {
  mkdirSync(staging(home), { recursive: true });
  const dir = join(staging(home), `fetch-${nowMs()}-${Math.random().toString(36).slice(2, 8)}`);
  if (o.kind === "folder") {
    copyPlugin(o.path, dir);
    return { dir, sha: null };
  }
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const clone = run("git", ["clone", "--quiet", "--no-checkout", o.url, dir], { env, timeoutMs: 5 * 60_000 });
  if (!clone.ok) throw new SourceError(`couldn't clone ${o.url}: ${(clone.stderr || clone.stdout).trim()}`);
  const co = run("git", ["-C", dir, "checkout", "--quiet", o.ref ?? "HEAD"], { env, timeoutMs: 60_000 });
  if (!co.ok) {
    toTrash(home, dir, "fetch");
    throw new SourceError(`${o.url} has no ${o.ref ?? "default branch"}: ${(co.stderr || co.stdout).trim()}`);
  }
  const sha = run("git", ["-C", dir, "rev-parse", "HEAD"], { env }).stdout.trim() || null;
  return { dir, sha };
}

/** A marketplace's entries: Claude Code's `.claude-plugin/marketplace.json` or Codex's `.agents/plugins/marketplace.json`. */
type Entry = { name: string; description: string; origin: Origin | null; why?: string };

function readMarketplace(root: string, base: Origin): Entry[] | null {
  const file = [join(root, ".claude-plugin", "marketplace.json"), join(root, ".agents", "plugins", "marketplace.json")].find(existsSync);
  if (!file) return null;
  let m: { plugins?: unknown[]; metadata?: { pluginRoot?: string } };
  try {
    m = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new SourceError(`${relative(root, file)} isn't JSON: ${(e as Error).message}`);
  }
  const pluginRoot = m.metadata?.pluginRoot ?? "";
  // A path in the marketplace's own source: the same folder or repository at the same commit, deeper.
  const local = (path: string): Origin => {
    const subdir = normalize(join(base.subdir ?? "", pluginRoot, path)).replace(/^\.\/?$/, "") || null;
    return { ...base, subdir };
  };
  return (m.plugins ?? []).flatMap((x): Entry[] => {
    const e = x as { name?: string; description?: string; source?: unknown };
    if (!e.name) return [];
    const s = e.source as Record<string, string> | string | undefined;
    const entry = (origin: Origin | null, why?: string): Entry => ({
      name: e.name as string,
      description: e.description ?? "",
      origin,
      ...(why ? { why } : {}),
    });
    if (typeof s === "string") return [entry(local(s))];
    if (!s) return [entry(null, "no source")];
    const ref = s.sha ?? s.ref ?? null;
    switch (s.source) {
      case "local":
      case "path":
        return [entry(local(s.path ?? "."))];
      case "github":
        return [entry({ kind: "git", url: `https://github.com/${s.repo}.git`, ref, subdir: s.path ?? null })];
      case "url":
      case "git":
        return [entry({ kind: "git", url: s.url as string, ref, subdir: s.path ?? null })];
      case "git-subdir":
        return [entry({ kind: "git", url: s.url as string, ref, subdir: s.path ?? null })];
      default:
        return [entry(null, `its source is ${s.source ?? "of no kind"}, which Radar doesn't fetch`)];
    }
  });
}

/** A plugin fetched into staging, read, and not yet in place. */
export type Staged = {
  plugin: Plugin;
  /** The plugin's folder in staging. */
  root: string;
  origin: Origin;
  sha: string | null;
  via: string | null;
  /** What to trash once it's moved in or abandoned. */
  leftovers: string[];
};

/** Fetches `spec` and finds the plugin in it: the source itself, or the marketplace entry `pick`. */
export function stage(home: Home, spec: string, pick?: string, o: { subdir?: string } = {}): Staged {
  const origin = parseSource(spec);
  if (o.subdir) origin.subdir = o.subdir;
  return stageOrigin(home, origin, pick, spec);
}

export function stageOrigin(home: Home, origin: Origin, pick: string | undefined, spec: string): Staged {
  const f = fetchOrigin(home, origin);
  const leftovers = [f.dir];
  try {
    const top = inside(f.dir, origin.subdir);
    const market = readMarketplace(top, origin);
    const asPlugin = readPlugin(home, top);
    if (market && (pick || !asPlugin)) {
      if (!pick)
        throw new SourceError(
          `${spec} is a marketplace: name the plugin to add (radar plugin add ${spec} <plugin>). It has: ${market.map((e) => e.name).join(", ") || "nothing"}`,
        );
      const e = market.find((x) => x.name === pick);
      if (!e) throw new SourceError(`${spec} has no plugin ${pick}. It has: ${market.map((x) => x.name).join(", ")}`);
      if (!e.origin) throw new SourceError(`${pick} can't be added: ${e.why}`);
      const sameSource =
        (e.origin.kind === "folder" && origin.kind === "folder" && e.origin.path === origin.path) ||
        (e.origin.kind === "git" && origin.kind === "git" && e.origin.url === origin.url && e.origin.ref === origin.ref);
      if (sameSource) {
        const root = inside(f.dir, e.origin.subdir);
        return found(home, root, e.origin, f.sha, spec, leftovers, pick);
      }
      const inner = stageOrigin(home, e.origin, undefined, e.origin.kind === "git" ? e.origin.url : e.origin.path);
      leftovers.push(...inner.leftovers);
      if (inner.plugin.name !== pick) throw new SourceError(`the marketplace's ${pick} is the plugin ${inner.plugin.name}`);
      return { ...inner, via: spec, leftovers };
    }
    if (pick && asPlugin && asPlugin.name !== pick) throw new SourceError(`${spec} is the plugin ${asPlugin.name}, not ${pick}`);
    return found(home, top, origin, f.sha, null, leftovers);
  } catch (e) {
    for (const l of leftovers) toTrash(home, l, "fetch");
    throw e;
  }
}

function found(
  home: Home,
  root: string,
  origin: Origin,
  sha: string | null,
  via: string | null,
  leftovers: string[],
  want?: string,
): Staged {
  const plugin = readPlugin(home, root);
  if (!plugin)
    throw new SourceError(
      `there's no plugin${origin.subdir ? ` in ${origin.subdir}` : ""}: no .claude-plugin/plugin.json, .codex-plugin/plugin.json, skills/ or SKILL.md`,
    );
  if (want && plugin.name !== want) throw new SourceError(`the marketplace's ${want} is the plugin ${plugin.name}`);
  return { plugin, root, origin, sha, via, leftovers };
}

/** Throws unless `actor` is the person. */
function personOnly(actor: Actor, what: string): void {
  if (!isPerson(String(actor)))
    throw new SourceError(`${what} is the person's: a plugin's scripts run as them. Tell them the command and why`);
}

/** A plugin Radar drafted itself is the person's or the lead's to put in use: the person said yes to it in chat, and
 *  its code is Radar's own. A worker drafts; it never releases. */
function personOrLead(actor: Actor, what: string, instead = "say in your handoff that the draft is ready"): void {
  const a = String(actor);
  if (!(isPerson(a) || a === "agent:lead" || a.endsWith(" via lead")))
    throw new SourceError(`${what} is your lead's (today, Radar) or the person's: ${instead}`);
}

/** Records which of the person's plugins Radar made (src/plugins/plugins.ts reads it). */
function recordOrigin(home: Home, name: string, madeByRadar: boolean): void {
  const file = originsFile(home);
  let all: Record<string, string> = {};
  try {
    all = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  } catch {}
  if (madeByRadar) all[name] = "made by Radar";
  else delete all[name];
  mkdirSync(pluginsDir(home), { recursive: true });
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
}

const sourceText = (o: Origin) => (o.kind === "folder" ? o.path : o.url);

/** Moves a staged plugin into ~/.radar/plugins/<name> and records where it came from. `draft`: it's one of Radar's
 *  own drafts (src/plugins/drafts.ts), which the lead may put in use too. */
export function addStaged(c: { db: Db; home: Home }, actor: Actor, s: Staged, o: { draft?: boolean } = {}): Plugin {
  if (o.draft) personOrLead(actor, "putting a draft plugin in use");
  else personOnly(actor, "adding a plugin");
  const name = s.plugin.name;
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new SourceError(`${name} isn't a name a plugin's folder can have`);
  const had = findPlugin(c.home, name);
  if ((had && had.origin !== "built-in") || existsSync(join(pluginsDir(c.home), name)))
    throw new SourceError(
      `there's already a plugin ${name} (radar plugin update ${name} brings it up to date; radar plugin remove ${name} takes it out)`,
    );
  const dest = join(pluginsDir(c.home), name);
  copyPlugin(s.root, dest);
  for (const l of s.leftovers) toTrash(c.home, l, "fetch");
  const now = nowMs();
  sources.remove(c.db, name);
  sources.insert(c.db, {
    name,
    kind: s.origin.kind,
    source: sourceText(s.origin),
    ref: s.origin.kind === "git" ? s.origin.ref : null,
    subdir: s.origin.subdir,
    via: s.via,
    sha: s.sha,
    version: s.plugin.version,
    added_by: String(actor),
    added_at: now,
    updated_at: now,
  });
  recordOrigin(c.home, name, Boolean(o.draft));
  event(c.db, actor, "plugin_added", null, { plugin: name, source: sourceText(s.origin), sha: s.sha, via: s.via, draft: Boolean(o.draft) });
  return readPlugin(c.home, dest, o.draft ? "made by Radar" : "added") as Plugin;
}

/** Drops a staged plugin that won't be added. */
export const abandon = (home: Home, s: Staged) => {
  for (const l of s.leftovers) toTrash(home, l, "fetch");
};

/** What a plugin will run as the person, for `add` to show before anything runs. */
export function runsWhat(p: Plugin): string[] {
  const r = p.manifest.radar;
  const out: string[] = [];
  if (p.bin.length) out.push(`commands agents can run: ${p.bin.map((b) => `bin/${b}`).join(", ")}`);
  for (const s of p.servers)
    out.push(
      `MCP server ${s.local}: ${typeof s.def.command === "string" ? [s.def.command, ...((s.def.args as string[]) ?? [])].join(" ") : `${String(s.def.url)} (hosted)`}`,
    );
  for (const x of r.setup ?? []) out.push(`setup, once: ${x.run.join(" ")}`);
  for (const x of r.programs ?? [])
    if (x.install)
      out.push(
        `may install for the whole machine, with your OK: ${x.name} (${Object.entries(x.install)
          .map(([m, k]) => `${m}: ${k}`)
          .join(", ")})`,
      );
  if (existsSync(join(p.root, "package.json"))) out.push("Node packages (package.json), with their install scripts off");
  if (existsSync(join(p.root, "pyproject.toml"))) out.push("Python packages (pyproject.toml), with uv");
  const hosts = p.manifest.json.network?.hosts;
  if (hosts?.length) out.push(`says it contacts: ${hosts.join(", ")}`);
  if (p.hooks) out.push("its hooks: never installed (every agent's action goes through Radar's own check)");
  return out;
}

/** The files under `root`, relative, for comparing two copies. */
function files(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      if ([".git", "node_modules", ".venv", "__pycache__"].includes(n)) continue;
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(relative(root, p), readFileSync(p, "utf8"));
    }
  };
  walk(root);
  return out;
}

/** Files that run code or decide what runs: a change to one is worth reading before it's applied. */
const RUNS =
  /(^|\/)(bin\/|hooks\/|scripts\/)|\.(py|js|mjs|cjs|ts|sh|bash)$|(^|\/)(\.mcp\.json|plugin\.json|package\.json|package-lock\.json|pnpm-lock\.yaml|pyproject\.toml|uv\.lock)$/;

export type Change = { version: [string | null, string | null]; manifest: string[]; runs: string[]; other: string[] };

/** What differs between the installed copy and a staged one. */
export function compare(installed: Plugin, next: Plugin): Change {
  const a = files(installed.root);
  const b = files(next.root);
  const changed: string[] = [];
  for (const [k, v] of b) if (a.get(k) !== v) changed.push(a.has(k) ? `changed ${k}` : `added ${k}`);
  for (const k of a.keys()) if (!b.has(k)) changed.push(`removed ${k}`);
  const path = (s: string) => s.replace(/^\w+ /, "");
  const ja = installed.manifest.json as Record<string, unknown>;
  const jb = next.manifest.json as Record<string, unknown>;
  const manifest: string[] = [];
  for (const k of new Set([...Object.keys(ja), ...Object.keys(jb)])) {
    if (k === "version" || k === "metadata") continue;
    if (JSON.stringify(ja[k]) !== JSON.stringify(jb[k])) manifest.push(k);
  }
  const ra = installed.manifest.radar as Record<string, unknown>;
  const rb = next.manifest.radar as Record<string, unknown>;
  for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)]))
    if (JSON.stringify(ra[k]) !== JSON.stringify(rb[k])) manifest.push(`metadata.radar.${k}`);
  return {
    version: [installed.version, next.version],
    manifest,
    runs: changed.filter((x) => RUNS.test(path(x))).sort(),
    other: changed.filter((x) => !RUNS.test(path(x))).sort(),
  };
}

export const unchanged = (c: Change) => !c.manifest.length && !c.runs.length && !c.other.length && c.version[0] === c.version[1];

/** Fetches a plugin's source again (its marketplace's entry, when it came from one; `ref` moves a git source). */
export function stageUpdate(c: { db: Db; home: Home }, name: string, ref?: string): Staged {
  builtInRefused(c.home, name, "updates with Radar");
  const row = sources.get(c.db, name);
  if (!row)
    throw new SourceError(
      `${name} was put in ~/.radar/plugins/ by hand, so Radar has nothing to update it from: replace its folder, or remove it and radar plugin add it`,
    );
  if (row.via && !ref) return stage(c.home, row.via, name);
  const origin: Origin =
    row.kind === "git"
      ? { kind: "git", url: row.source, ref: ref ?? row.ref, subdir: row.subdir }
      : { kind: "folder", path: row.source, subdir: row.subdir };
  if (origin.kind === "folder" && !isDir(origin.path))
    throw new SourceError(`${name} came from ${origin.path}, which isn't there any more`);
  return stageOrigin(c.home, origin, undefined, sourceText(origin));
}

/** Puts a staged update in place: the old copy to the trash, its data folder kept. */
export function applyUpdate(c: { db: Db; home: Home }, actor: Actor, s: Staged, o: { draft?: boolean } = {}): Plugin {
  if (o.draft) personOrLead(actor, "updating a plugin from Radar's draft");
  else personOnly(actor, "updating a plugin");
  const cur = findPlugin(c.home, s.plugin.name);
  if (!cur) throw new SourceError(`no plugin ${s.plugin.name} (radar plugin list)`);
  const dest = join(pluginsDir(c.home), s.plugin.name);
  const old = toTrash(c.home, cur.root, `${s.plugin.name}-old`);
  copyPlugin(s.root, dest);
  for (const l of s.leftovers) toTrash(c.home, l, "fetch");
  sources.patch(c.db, s.plugin.name, {
    sha: s.sha,
    version: s.plugin.version,
    updated_at: nowMs(),
    ...(s.origin.kind === "git" ? { ref: s.origin.ref } : {}),
  });
  event(c.db, actor, "plugin_updated", null, { plugin: s.plugin.name, sha: s.sha, version: s.plugin.version, previous: old });
  return readPlugin(c.home, dest, cur.origin) as Plugin;
}

/** A built-in plugin is Radar's: it changes with Radar, and one of yours with its name replaces it. */
function builtInRefused(home: Home, name: string, why: string) {
  if (findPlugin(home, name)?.origin === "built-in")
    throw new SourceError(
      `${name} is built in: it ${why}. To change it, add your own plugin named ${name}, which replaces it (copy its folder from radar plugin check ${name})`,
    );
}

/** Takes a plugin out: its folder and its data folder to the trash, its source and settings forgotten. */
export function removePlugin(c: { db: Db; home: Home }, actor: Actor, name: string): string[] {
  personOnly(actor, "removing a plugin");
  builtInRefused(c.home, name, "comes with Radar, so it stays");
  const p = findPlugin(c.home, name);
  if (!p) throw new SourceError(`no plugin ${name} (radar plugin list)`);
  const trashed = [toTrash(c.home, p.root, name), toTrash(c.home, dataDir(c.home, name), `${name}-data`)].filter((x): x is string =>
    Boolean(x),
  );
  for (const k of Object.keys(p.manifest.json.userConfig ?? {})) {
    settings.remove(c.db, name, k);
    if (getMeta(c.db, secretName(name, k))) deleteSecret(c, String(actor), secretName(name, k));
  }
  sources.remove(c.db, name);
  forgetScopes(c.db, name);
  recordOrigin(c.home, name, false);
  event(c.db, actor, "plugin_removed", null, { plugin: name, trash: trashed });
  return trashed;
}

/** Switches a plugin on or off (src/plugins/plugins.ts reads it). Off only narrows what agents can do, so the lead may
 *  switch one off; switching one on is the person's, as adding one is. Returns whether anything changed. */
export function setEnabled(c: { db: Db; home: Home }, actor: Actor, name: string, on: boolean): boolean {
  if (on) personOnly(actor, "switching a plugin on");
  else personOrLead(actor, "switching a plugin off", "tell your lead what's wrong with it");
  if (!findPlugin(c.home, name)) throw new SourceError(`no plugin ${name} (radar plugin list)`);
  const off = pluginsOff(c.home);
  if (off.has(name) === !on) return false;
  if (on) off.delete(name);
  else off.add(name);
  mkdirSync(pluginsDir(c.home), { recursive: true });
  writeFileSync(offFile(c.home), `${JSON.stringify([...off].sort(), null, 2)}\n`);
  event(c.db, actor, on ? "plugin_on" : "plugin_off", null, { plugin: name });
  return true;
}
