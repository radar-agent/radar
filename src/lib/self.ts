// How to run this radar from a shell: this node and this checkout's entry point, so tabs and hooks never pick up a
// different install.
import { delimiter, join } from "node:path";
import { APP_ROOT, type Home } from "./home.ts";
import { point } from "./modules.ts";

export const BIN = join(APP_ROOT, "bin", "radar.js");
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export const RADAR_CMD = `${shq(process.execPath)} ${shq(BIN)}`;

/** The shell command a harness runs for one of Radar's hooks. The guardrail (pre-tool) fails closed: if Radar can't
 *  run at all, the command exits 2, which Claude Code and Codex read as "block this call" (any other failure lets the
 *  call run). Radar's own errors already answer with a deny (cmdHook). */
export const hookCommand = (event: string, harness: string): string => {
  const cmd = `${RADAR_CMD} hook ${event} --harness ${harness}`;
  return event === "pre-tool"
    ? `${cmd} || { echo "Radar's guardrail couldn't run, so this tool call is refused (radar doctor says why)" >&2; exit 2; }`
    : cmd;
};

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

/** Folders a module adds to the end of every agent's PATH, given Radar's home folder (the plugins module: its plugins'
 *  `bin/` commands). Last, so none of them shadows a program the agent already has. */
export const AGENT_PATH = point<(homeRoot: string) => string | null>("agent-path");

/** Writes <home>/bin/radar, a shim for this radar, and returns PATH with it first and AGENT_PATH's folders last: every
 * agent Radar starts (in a tab or headless) can run `radar …` whether Radar was installed with npm or runs from a
 * checkout. */
export function pathWithRadar(homeRoot: string, path = process.env.PATH ?? "/usr/bin:/bin"): string {
  const dir = join(homeRoot, "bin");
  const shim = join(dir, "radar");
  const body = `#!/bin/sh\nexec ${RADAR_CMD} "$@"\n`;
  if (!existsSync(shim) || readFileSync(shim, "utf8") !== body) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(shim, body, { mode: 0o755 });
  }
  const extra: string[] = [];
  for (const f of AGENT_PATH.list())
    try {
      const d = f(homeRoot);
      if (d && !path.split(delimiter).includes(d)) extra.push(d);
    } catch {}
  return [dir, path, ...extra].join(delimiter);
}

/** Environment every tab Radar opens gets on top of Herdr's: its home, and the shim first on PATH. */
export const tabEnv = (home: Home): Record<string, string> => ({ RADAR_HOME: home.root, PATH: pathWithRadar(home.root) });
