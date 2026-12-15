// Plugins' `bin/` commands on every agent's PATH, as Claude Code puts them on its own: one shim per command in
// ~/.radar/plugins-bin/, each running `radar plugin run <plugin> <command>`, so a command gets the plugin's environment
// and settings and is refused to a role that doesn't use the plugin. The first plugin to name a command has it.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homeAt } from "../lib/home.ts";
import { RADAR_CMD, shq } from "../lib/self.ts";
import { listPlugins } from "./plugins.ts";

export const binDir = (homeRoot: string) => join(homeRoot, "plugins-bin");

const MARK = "# radar plugin shim";
const shim = (plugin: string, cmd: string) => `#!/bin/sh\n${MARK}\nexec ${RADAR_CMD} plugin run ${shq(plugin)} ${shq(cmd)} "$@"\n`;

/** Which plugin has each command on agents' PATH: the first plugin (in the order Radar reads them) to name it. */
export function binOwners(homeRoot: string): Map<string, string> {
  const owners = new Map<string, string>();
  for (const p of listPlugins(homeAt(homeRoot))) for (const cmd of p.bin) if (!owners.has(cmd)) owners.set(cmd, p.name);
  return owners;
}

/** Brings ~/.radar/plugins-bin/ in line with the installed plugins and returns it, or null when no plugin has a
 *  command. Only its own shims are ever removed. */
export function syncBin(homeRoot: string): string | null {
  const want = new Map<string, string>();
  for (const p of listPlugins(homeAt(homeRoot))) for (const cmd of p.bin) if (!want.has(cmd)) want.set(cmd, shim(p.name, cmd));
  const dir = binDir(homeRoot);
  if (!want.size && !existsSync(dir)) return null;
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (want.has(name)) continue;
    try {
      if (readFileSync(path, "utf8").includes(MARK)) rmSync(path);
    } catch {}
  }
  for (const [name, body] of want) {
    const path = join(dir, name);
    if (existsSync(path) && readFileSync(path, "utf8") === body) continue;
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  }
  return want.size ? dir : null;
}
