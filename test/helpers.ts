import "./setup.ts"; // no test reaches the person's real Herdr
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Db, openDb } from "../src/data/db.ts";
import { type Config, DEFAULT_CONFIG } from "../src/lib/config.ts";
import { ensureHome, type Home, homeAt } from "../src/lib/home.ts";
import { consoleLogger } from "../src/lib/log.ts";
import type { PoolCtx } from "../src/pool/pool.ts";

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  RADAR_NO_TMUTIL: "1",
  RADAR_VAULT: "file", // tests never touch the real keychain
  RADAR_NO_GPU_PROBE: "1", // or ask the system for its GPU in every temp home
});

/** A fake `docker` first on PATH, so no test reaches the person's Docker:
 *  - `compose ls` prints the file `$FAKE_DOCKER/ls.json` (none: no projects);
 *  - each `compose -p <name> down` is appended to `$FAKE_DOCKER/down`;
 *  - `system df` prints `$FAKE_DOCKER/df.<n>.json` on its n-th call (from 0; past the last one, the last), or nothing;
 *  - `images` lists alpine:latest when free space is scripted (`$FAKE_DOCKER/free.0`), else nothing;
 *  - `run … df -kP /` prints a df line whose free KB is `$FAKE_DOCKER/free.<n>` on its n-th call, like `system df`;
 *  - every prune is appended, whole, to `$FAKE_DOCKER/prune`;
 *  - `ps`, `image ls` and `volume ls` print `ps.jsonl`, `images.jsonl` and `volumes.jsonl`; `rm -f -v <c>`, `image rm`
 *    and `volume rm` append what they remove to `rm`, `rmi` and `rmv`;
 *  - `compose port <service> <port>` prints `port.<service>` (none: it fails). */
export const FAKE_DOCKER = mkdtempSync(join(tmpdir(), "radar-fake-docker-"));
writeFileSync(
  join(FAKE_DOCKER, "docker"),
  [
    "#!/bin/sh",
    `d=${JSON.stringify(FAKE_DOCKER)}`,
    `if [ "$1" = ps ]; then cat "$d/ps.jsonl" 2>/dev/null; exit 0; fi`,
    `if [ "$1" = rm ]; then shift; shift; shift; echo "$*" >> "$d/rm"; exit 0; fi`,
    `if [ "$1" = image ] && [ "$2" = ls ]; then cat "$d/images.jsonl" 2>/dev/null; exit 0; fi`,
    `if [ "$1" = image ] && [ "$2" = rm ]; then echo "$3" >> "$d/rmi"; exit 0; fi`,
    `if [ "$1" = volume ] && [ "$2" = ls ]; then cat "$d/volumes.jsonl" 2>/dev/null; exit 0; fi`,
    `if [ "$1" = volume ] && [ "$2" = rm ]; then echo "$3" >> "$d/rmv"; exit 0; fi`,
    `if [ "$2" = port ]; then cat "$d/port.$3" 2>/dev/null || exit 1; exit 0; fi`,
    `if [ "$2" = ls ]; then cat "$d/ls.json" 2>/dev/null || echo "[]"; exit 0; fi`,
    `if [ "$2" = -p ]; then echo "$3" >> "$d/down"; exit 0; fi`,
    `if [ "$1" = system ] && [ "$2" = df ]; then n=$(cat "$d/dfn" 2>/dev/null || echo 0); echo $((n+1)) > "$d/dfn"; f="$d/df.$n.json"; while [ ! -f "$f" ] && [ "$n" -gt 0 ]; do n=$((n-1)); f="$d/df.$n.json"; done; cat "$f" 2>/dev/null; exit 0; fi`,
    `if [ "$1" = images ]; then [ -f "$d/free.0" ] && echo "alpine:latest"; exit 0; fi`,
    `if [ "$1" = run ]; then n=$(cat "$d/freen" 2>/dev/null || echo 0); echo $((n+1)) > "$d/freen"; f="$d/free.$n"; while [ ! -f "$f" ] && [ "$n" -gt 0 ]; do n=$((n-1)); f="$d/free.$n"; done; [ -f "$f" ] || exit 1; echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; echo "overlay 100000000 1 $(cat "$f") 1% /"; exit 0; fi`,
    `if [ "$2" = prune ]; then echo "$*" >> "$d/prune"; exit 0; fi`,
    "exit 0",
    "",
  ].join("\n"),
  { mode: 0o755 },
);
process.env.PATH = `${FAKE_DOCKER}:${process.env.PATH ?? ""}`;
process.on("exit", () => rmSync(FAKE_DOCKER, { recursive: true, force: true }));

/** Scripts the fake Docker's `system df`: one reading per call, in GB ({images, cache, volumes?, containers?}), and
 *  `free` GB on its disk (read by `df` in a container), one per call; clears what earlier tests recorded. Returns the
 *  prunes it ran, read after the code under test. */
export function fakeDockerDisk(
  readings: { images: number; cache: number; volumes?: number; containers?: number }[],
  o: { free?: number[] } = {},
): () => string[] {
  for (const f of readdirSync(FAKE_DOCKER)) if (f !== "docker") rmSync(join(FAKE_DOCKER, f), { force: true });
  (o.free ?? []).forEach((g, i) => {
    writeFileSync(join(FAKE_DOCKER, `free.${i}`), String(Math.round((g * 1e9) / 1024)));
  });
  readings.forEach((r, i) => {
    const rows = [
      { Type: "Images", Size: `${r.images}GB` },
      { Type: "Containers", Size: `${r.containers ?? 0}B` },
      { Type: "Local Volumes", Size: `${r.volumes ?? 0}GB` },
      { Type: "Build Cache", Size: `${r.cache}GB` },
    ];
    writeFileSync(join(FAKE_DOCKER, `df.${i}.json`), `${rows.map((x) => JSON.stringify(x)).join("\n")}\n`);
  });
  return () => (existsSync(join(FAKE_DOCKER, "prune")) ? readFileSync(join(FAKE_DOCKER, "prune"), "utf8").trim().split("\n") : []);
}

/** No disk budget at all, Docker's included, so pool tests never start a detached Docker check. */
export const NO_BUDGET = { minFreeGiB: 0, minFreeInodePct: 0, dockerMaxGB: 0 };

export type World = { dir: string; home: Home; db: Db; upstream: string; clone: string; pc: PoolCtx; cfg: Config; cleanup: () => void };

export const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A temp world: a Radar home, an upstream repo with one commit (a lockfile and a .gitignore for node_modules), and
 * the user's clone of it. */
export function world(): World {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "radar-test-")));
  const home = ensureHome(homeAt(join(dir, "home")));
  const upstream = join(dir, "upstream");
  mkdirSync(upstream);
  g(upstream, "init", "-q", "-b", "main");
  writeFileSync(join(upstream, "README.md"), "hi\n");
  writeFileSync(join(upstream, "package-lock.json"), '{"v":1}\n');
  writeFileSync(join(upstream, ".gitignore"), "node_modules/\ndist/\n");
  g(upstream, "add", "-A");
  g(upstream, "commit", "-qm", "init");
  const clone = join(dir, "clone");
  g(dir, "clone", "-q", upstream, clone);
  const db = openDb(home.db);
  const cfg: Config = { ...DEFAULT_CONFIG, budget: NO_BUDGET, maxAttempts: 3, retryBaseMs: 1000, schedule: [] };
  const pc: PoolCtx = { db, home, log: consoleLogger("test", "off"), actor: "test", budget: NO_BUDGET };
  return {
    dir,
    home,
    db,
    upstream,
    clone,
    pc,
    cfg,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** What `fn` printed, with what it returned or the error it threw. */
export async function printed(fn: () => unknown): Promise<{ text: string; result?: unknown; error?: Error }> {
  const { stdout, stderr } = process;
  const write = [stdout.write, stderr.write] as const;
  let text = "";
  stdout.write = stderr.write = ((s: string) => {
    text += String(s);
    return true;
  }) as typeof stdout.write;
  try {
    const result = await fn();
    return { text, result };
  } catch (error) {
    return { text, error: error as Error };
  } finally {
    [stdout.write, stderr.write] = write;
  }
}
