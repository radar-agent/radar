// Filesystem hygiene: keep OS indexers out of directories full of generated files, check there is room before
// making anything, and delete large trees slowly enough that the machine stays usable.
//
// Why: deleting tens of millions of dependency files while Spotlight and fseventsd index them can make a Mac
// unusable, and in the worst case corrupt its disk.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, rmdirSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "./log.ts";

/** Keeps indexers and backups out of `dir`. Spotlight on current macOS honours a `.noindex` suffix on the directory
 * name (callers name the heavy directories that way: see home.ts) and hidden dot-directories; the
 * `.metadata_never_index` file dropped here only helps older systems. Time Machine gets a sticky exclusion
 * (`tmutil addexclusion`, which sets an xattr that moves with the directory). Best effort and idempotent; returns what
 * it did so callers can log it. */
export function excludeFromIndexing(dir: string): { spotlight: boolean; timeMachine: boolean } {
  const marker = join(dir, ".metadata_never_index");
  let spotlight = existsSync(marker);
  if (!spotlight) {
    try {
      writeFileSync(marker, "");
      spotlight = true;
    } catch {
      spotlight = false;
    }
  }
  // tmutil can take seconds (or stall without Full Disk Access), so it's tried once per directory and the outcome
  // remembered in a marker; RADAR_NO_TMUTIL=1 skips it (tests).
  const tmMarker = join(dir, ".radar-tm");
  let timeMachine = existsSync(tmMarker) && readFileSync(tmMarker, "utf8").startsWith("ok");
  if (process.platform === "darwin" && !existsSync(tmMarker) && process.env.RADAR_NO_TMUTIL !== "1") {
    const r = spawnSync("tmutil", ["addexclusion", dir], { stdio: "ignore", timeout: 5000 });
    timeMachine = r.status === 0;
    try {
      writeFileSync(tmMarker, timeMachine ? "ok\n" : `failed (status ${r.status})\n`);
    } catch {}
  }
  return { spotlight, timeMachine };
}

export type DiskSpace = { freeBytes: number; freeInodes: number; totalInodes: number };

export function diskSpace(path: string): DiskSpace {
  const s = statfsSync(path);
  return { freeBytes: s.bavail * s.bsize, freeInodes: s.ffree, totalInodes: s.files };
}

/** The disk budget. `dockerMaxGB`/`dockerTargetGB`: Docker's own disk (images, containers, volumes, build cache, as
 *  `docker system df` reports them, in GB): past the max, Radar prunes build cache and dangling images until it's under
 *  the target. `dockerMinFreeGB`: under this free on Docker's disk, it prunes too, and no work starts in a checkout on
 *  this machine until there's room (src/pool/docker.ts). dockerMaxGB 0 turns all of Docker's off. In GB, not a share
 *  of the disk: Docker doesn't report its disk's size. Missing (older configs) means the defaults. */
export type Budget = {
  minFreeGiB: number;
  minFreeInodePct: number;
  dockerMaxGB?: number;
  dockerTargetGB?: number;
  dockerMinFreeGB?: number;
};

export const DEFAULT_BUDGET: Budget = { minFreeGiB: 20, minFreeInodePct: 5, dockerMaxGB: 80, dockerTargetGB: 60, dockerMinFreeGB: 10 };

/** Why there isn't room to make or fill a checkout at `path`, or null when there is. */
export function budgetProblem(path: string, b: Budget = DEFAULT_BUDGET, space = diskSpace(path)): string | null {
  const gib = space.freeBytes / 2 ** 30;
  if (gib < b.minFreeGiB) return `only ${gib.toFixed(1)} GiB free at ${path} (budget: ${b.minFreeGiB} GiB)`;
  if (space.totalInodes > 0) {
    const pct = (space.freeInodes / space.totalInodes) * 100;
    if (pct < b.minFreeInodePct) return `only ${pct.toFixed(1)}% of file slots free at ${path} (budget: ${b.minFreeInodePct}%)`;
  }
  return null;
}

/** Deletes the tree at `dir` file by file, pausing `pauseMs` after every `batch` entries so indexers and the disk
 * keep up. Never follows symlinks. Calls `progress` with the running count. Returns the number of entries removed. */
export function throttledDelete(dir: string, o: { batch?: number; pauseMs?: number; progress?: (n: number) => void } = {}): number {
  const batch = o.batch ?? 2000;
  const pauseMs = o.pauseMs ?? 50;
  let n = 0;
  const tick = () => {
    n++;
    if (n % batch === 0) {
      o.progress?.(n);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauseMs);
    }
  };
  const walk = (p: string) => {
    const st = lstatSync(p);
    if (st.isDirectory()) {
      for (const name of readdirSync(p)) walk(join(p, name));
      rmdirSync(p);
    } else {
      unlinkSync(p);
    }
    tick();
  };
  if (existsSync(dir)) walk(dir);
  o.progress?.(n);
  return n;
}

/** Deletes everything in the trash folder, slowly (throttledDelete), one item at a time: `progress` hears the entries
 *  removed so far, `deleted` each item as it's gone. Returns how many items there were. */
export function emptyTrash(
  trash: string,
  log: Logger,
  o: { progress?: (entries: number) => void; deleted?: (name: string) => void } = {},
): number {
  const items = readdirSync(trash).filter((n) => !n.startsWith("."));
  for (const name of items) {
    const p = join(trash, name);
    log.info("trash.delete", `deleting ${name} (throttled)`);
    const n = throttledDelete(p, { ...(o.progress ? { progress: o.progress } : {}) });
    o.deleted?.(name);
    log.info("trash.deleted", `removed ${name}`, { entries: n });
  }
  return items.length;
}
