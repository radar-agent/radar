// What a plugin's own processes run with (`radar plugin run`, its install steps, its MCP servers): its folders, its
// Python and Node packages first on PATH, its `metadata.radar.env`, and its settings, sensitive ones read from the vault
// into that process alone, and the style what it makes wears (RADAR_STYLE_*, src/styles/styles.ts). And which command `radar plugin run <plugin> <command>` means.
import { existsSync, statSync } from "node:fs";
import { delimiter, extname, join, normalize, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Db } from "../data/db.ts";
import { loadConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { pathWithRadar } from "../lib/self.ts";
import { styleEnv } from "../styles/styles.ts";
import { settingValues } from "./config.ts";
import { dataDir, type Plugin } from "./plugins.ts";
import { expand, rootEnv, which } from "./requirements.ts";

/** `CLAUDE_PLUGIN_OPTION_<KEY>`: how Claude Code hands a setting to a plugin's processes. */
const optionVar = (key: string) => `CLAUDE_PLUGIN_OPTION_${key.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

/** The variables `${…}` in a plugin's manifest may name: its folders, `user_config.<key>`, and the environment. */
export function pluginVars(home: Home, p: Plugin, settings: Record<string, string>, env: NodeJS.ProcessEnv): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) vars[k] = v;
  Object.assign(vars, rootEnv(home, p));
  for (const [k, v] of Object.entries(settings)) vars[`user_config.${k}`] = v;
  return vars;
}

/** The environment a plugin's process gets on top of `env`. `settings: false` leaves its settings out (an install
 *  step, which needs none). */
/** The hook that lets a plugin's ES modules import its packages (node-packages.ts; .js in a built install). */
const NODE_PACKAGES = join(import.meta.dirname, `node-packages${extname(import.meta.filename)}`);

export function pluginEnv(
  c: { db: Db; home: Home },
  p: Plugin,
  env: NodeJS.ProcessEnv = process.env,
  o: { settings?: boolean } = {},
): NodeJS.ProcessEnv {
  const data = dataDir(c.home, p.name);
  const settings = o.settings === false ? {} : settingValues(c, p.name);
  const vars = pluginVars(c.home, p, settings, env);
  const venv = join(data, ".venv");
  const modules = join(data, "node_modules");
  // Radar's own shim comes right after the plugin's folders, so the plugin's `radar …` is the Radar that ran it.
  const path = [join(p.root, "bin"), join(venv, "bin"), join(modules, ".bin"), pathWithRadar(c.home.root, env.PATH)].join(delimiter);
  // A variable whose value is only an unset setting is left out, so a script sees it unset rather than empty.
  const own = Object.fromEntries(
    Object.entries(p.manifest.radar.env ?? {})
      .map(([k, v]) => [k, expand(v, vars)] as const)
      .filter(([, v]) => v !== ""),
  );
  return {
    ...env,
    ...styleEnv(c.home, outputStyle(c.home)),
    ...rootEnv(c.home, p),
    ...(existsSync(venv) ? { VIRTUAL_ENV: venv } : {}),
    ...(existsSync(modules)
      ? { NODE_PATH: modules, NODE_OPTIONS: [env.NODE_OPTIONS, `--import=${pathToFileURL(NODE_PACKAGES).href}`].filter(Boolean).join(" ") }
      : {}),
    ...Object.fromEntries(Object.entries(settings).map(([k, v]) => [optionVar(k), v])),
    ...own,
    // What the services module holds its commands to for this plugin (src/services/script-use.ts).
    RADAR_HOME: c.home.root,
    RADAR_PLUGIN: p.name,
    RADAR_PLUGIN_SERVICES: declaredServices(p),
    PATH: path,
  };
}

/** Every service the plugin or one of its skills says it uses, at the most access any asks: `linear:read,slack:write`. */
export function declaredServices(p: Plugin): string {
  const r = p.manifest.radar;
  const all = new Map<string, "read" | "write">();
  for (const n of [r, ...Object.values(r.skills ?? {})])
    for (const [id, access] of Object.entries(n.services ?? {})) if (all.get(id) !== "write") all.set(id, access);
  return [...all].map(([id, access]) => `${id}:${access}`).join(",");
}

function outputStyle(home: Home): string {
  try {
    return loadConfig(home).outputStyle;
  } catch {
    return "radar";
  }
}

const isFile = (p: string) => existsSync(p) && statSync(p).isFile();

/** What `radar plugin run <plugin> <command> [args]` runs, first match: a command in its `bin/`; a file in the plugin
 *  by its path (`skills/x/scripts/y.py`); a program its packages installed (in its `.venv` or `node_modules`); a
 *  subcommand of its main command (`bin/<plugin> <command>`); a program on PATH (`python3`, `npx`). A script by path
 *  runs with the plugin's Python or Node when its name says which. Null: nothing by that name. */
export function resolveCommand(home: Home, p: Plugin, command: string, env: NodeJS.ProcessEnv): string[] | null {
  const data = dataDir(home, p.name);
  if (!command.includes("/") && p.bin.includes(command)) return [join(p.root, "bin", command)];
  const file = normalize(join(p.root, command));
  if (command.includes("/") && (file.startsWith(p.root + sep) || file === p.root) && isFile(file)) {
    if (/\.py$/.test(file)) return [which("python3", env) ?? which("python", env) ?? "python3", file];
    if (/\.(m?js|cjs)$/.test(file)) return ["node", file];
    return [file];
  }
  if (command.includes("/")) return null;
  for (const dir of [join(data, ".venv", "bin"), join(data, "node_modules", ".bin")])
    if (isFile(join(dir, command))) return [join(dir, command)];
  if (p.bin.includes(p.name.split(":").pop() ?? p.name)) return [join(p.root, "bin", p.name), command];
  const onPath = which(command, env);
  return onPath ? [onPath] : null;
}
