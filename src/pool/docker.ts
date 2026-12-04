// Docker's own disk, kept under a budget. Workers' stacks build images and fill Docker's build cache, and Docker's disk
// (on Docker Desktop, a VM image with a fixed size) fills up long before the machine's does: on 2026-12-01 it ran out
// and stopped every stack. Disk is a hard constraint (AGENTS.md), so:
//
//   - past `budget.dockerMaxGB` used, or under `budget.dockerMinFreeGB` free, Radar prunes until Docker is under
//     `budget.dockerTargetGB` with the floor free: dangling images (`<none>`) first, then all unused build cache;
//   - under the floor, no work starts in a checkout on this machine (the conductor asks `dockerRoom`) until a prune
//     makes room. A run that has started keeps going.
//
// It never prunes tagged images, volumes or containers: those may be the person's own work, and volumes hold data.
//
// The prunes are plain `docker image prune -f` and `docker builder prune -f`, with no filter or size: on Docker 29
// with the containerd image store, `--filter until=24h` and `--max-used-space` both exited 0 and freed nothing four
// times running while 13–19 GB was reclaimable, and the disk filled (2026-12-01). Each step records what it freed.
//
// Free space is read where it's true: `df` in a throwaway container (`--network none`, an image already here, never a
// pull), whose root is on Docker's own disk. `docker system df` says what Docker uses, not what's left.
//
// The check runs detached (`radar pool docker --prune`): a prune can take minutes, and the callers are the conductor,
// the worker machine's daemon and checkout releases. It's started after a checkout's release, by the conductor's and
// the worker machine's ticks (so a long run filling the disk is caught, not only its end), and when the floor stops
// work. A cursor in the database keeps it to one check per machine every ten minutes.
import { spawn, spawnSync } from "node:child_process";
import { type Actor, type Db, event } from "../data/db.ts";
import { dockerOverSince } from "../data/queries/pool.ts";
import * as cursors from "../data/tables/cursors.ts";
import type { Home } from "../lib/home.ts";
import { type Budget, DEFAULT_BUDGET } from "../lib/hygiene.ts";
import type { Logger } from "../lib/log.ts";
import { BIN } from "../lib/self.ts";
import { nowMs } from "../lib/time.ts";
import { noteDocker } from "../machines/vitals.ts";

const GB = 1e9; // Docker reports sizes in SI units (19.57GB), so the budget is in them too
const EVERY_MS = 10 * 60_000;
const ROOM_MS = 60_000;
const CLAIM = "docker_budget_checked";

export type DockerUse = { images: number; containers: number; volumes: number; cache: number; total: number };

/** "19.57GB", "942.1kB", "0B" (Docker's sizes, SI) as bytes; NaN for anything else. */
export function parseSize(s: string): number {
  const m = /^([\d.]+)\s*([kKMGTP]?i?B)$/.exec(s.trim());
  if (!m) return Number.NaN;
  const unit = m[2] as string;
  const pow = { B: 0, k: 1, K: 1, M: 2, G: 3, T: 4, P: 5 }[unit[0] as "B"] ?? 0;
  return Number(m[1]) * (unit.includes("i") ? 1024 : 1000) ** pow;
}

/** What Docker uses, from `docker system df`; null where Docker isn't installed or isn't running. */
export function dockerUse(): DockerUse | null {
  const r = spawnSync("docker", ["system", "df", "--format", "json"], { encoding: "utf8", timeout: 120_000 });
  if (r.status !== 0 || !r.stdout?.trim()) return null;
  const use: DockerUse = { images: 0, containers: 0, volumes: 0, cache: 0, total: 0 };
  const key: Record<string, keyof DockerUse> = {
    Images: "images",
    Containers: "containers",
    "Local Volumes": "volumes",
    "Build Cache": "cache",
  };
  let seen = 0;
  for (const line of r.stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { Type?: string; Size?: string };
      const k = key[row.Type ?? ""];
      const n = parseSize(row.Size ?? "");
      if (k && Number.isFinite(n)) {
        use[k] = n;
        seen++;
      }
    } catch {}
  }
  if (!seen) return null;
  use.total = use.images + use.containers + use.volumes + use.cache;
  return use;
}

// Images that have `df`, tried first; then any tagged image here.
const WITH_DF = /^(busybox|alpine|debian|ubuntu|node|python|postgres|redis)(:|$)/;

/** Bytes free on Docker's own disk, from `df` in a throwaway container; 0 when Docker says there's no space left to
 *  start one; null when it can't tell (Docker isn't running, or no image here has `df`). */
export function dockerFree(): number | null {
  const ls = spawnSync("docker", ["images", "--format", "{{.Repository}}:{{.Tag}}"], { encoding: "utf8", timeout: 60_000 });
  if (ls.status !== 0) return null;
  const tagged = (ls.stdout ?? "")
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && !s.includes("<none>"));
  const order = [...new Set([...tagged.filter((t) => WITH_DF.test(t.split("/").at(-1) ?? "")), ...tagged])].slice(0, 4);
  for (const image of order) {
    const r = spawnSync("docker", ["run", "--rm", "--network", "none", "--pull", "never", "--entrypoint", "df", image, "-kP", "/"], {
      encoding: "utf8",
      timeout: 60_000,
    });
    if (r.status !== 0) {
      if (/no space left on device/i.test(r.stderr ?? "")) return 0;
      continue;
    }
    const kb = Number((r.stdout ?? "").trim().split("\n").at(-1)?.split(/\s+/)[3]);
    if (Number.isFinite(kb)) return kb * 1024;
  }
  return null;
}

export const gb = (bytes: number) => `${(bytes / GB).toFixed(1)} GB`;

export type DockerLimits = { max: number; target: number; floor: number };

/** The budget's limits in bytes, or null when it's off. */
export function dockerLimits(b: Budget | undefined): DockerLimits | null {
  const max = b?.dockerMaxGB ?? DEFAULT_BUDGET.dockerMaxGB ?? 0;
  if (!max) return null;
  const target = Math.min(b?.dockerTargetGB ?? DEFAULT_BUDGET.dockerTargetGB ?? max, max);
  const floor = b?.dockerMinFreeGB ?? DEFAULT_BUDGET.dockerMinFreeGB ?? 0;
  return { max: max * GB, target: target * GB, floor: floor * GB };
}

export type PruneStep = { name: string; freed: number };
export type Pruned = {
  before: DockerUse;
  after: DockerUse;
  freeBefore: number | null;
  freeAfter: number | null;
  steps: PruneStep[];
  over: boolean;
} | null;

/** Prunes when Docker is over its max or under its free floor, until it's under the target with the floor free.
 *  Every prune has -f: run unattended, Docker's confirmation prompt would wait forever. Returns null where Docker
 *  isn't there or the budget is off; `steps` is empty when there was nothing to do. */
export function dockerBudget(c: { db: Db; actor: Actor; log: Logger; budget?: Budget }): Pruned {
  const lim = dockerLimits(c.budget);
  if (!lim) return null;
  const before = dockerUse();
  if (!before) return null;
  const freeBefore = dockerCheck.free();
  let use = before;
  let free = freeBefore;
  const low = () => free !== null && free < lim.floor;
  // The reading, for this machine's vitals (the Machines page): never in the way of the check.
  const note = () => {
    try {
      noteDocker(c.db, { used: use.total, free, max: lim.max, floor: lim.floor, at: nowMs() });
    } catch {}
  };
  if (use.total <= lim.max && !low()) {
    note();
    return { before, after: before, freeBefore, freeAfter: free, steps: [], over: false };
  }
  const steps: PruneStep[] = [];
  const plan: { name: string; args: string[] }[] = [
    { name: "dangling images", args: ["image", "prune", "-f"] },
    { name: "unused build cache", args: ["builder", "prune", "-f"] },
  ];
  for (const s of plan) {
    if (use.total <= lim.target && !low()) break;
    const r = spawnSync("docker", s.args, { encoding: "utf8", timeout: 30 * 60_000 });
    if (r.status !== 0) {
      c.log.warn("docker.prune_failed", `couldn't prune ${s.name}: ${(r.stderr ?? "").trim().split("\n").at(-1) ?? r.status}`);
      continue;
    }
    const was = use.total;
    use = dockerUse() ?? use;
    free = dockerCheck.free() ?? free;
    steps.push({ name: s.name, freed: Math.max(0, was - use.total) });
  }
  const over = use.total > lim.max || low();
  note();
  const freed = Math.max(0, before.total - use.total);
  const room = free === null ? "" : `, ${gb(free)} free (floor ${gb(lim.floor)})`;
  c.log[over ? "warn" : "info"](
    "docker.pruned",
    `Docker was at ${gb(before.total)} (budget ${gb(lim.max)})${freeBefore === null ? "" : `, ${gb(freeBefore)} free`}; pruned ${steps.map((s) => `${s.name} (${gb(s.freed)})`).join(", ") || "nothing"}: now ${gb(use.total)}${room}`,
  );
  event(c.db, c.actor, "docker_pruned", null, {
    before: before.total,
    after: use.total,
    freed,
    free_before: freeBefore,
    free_after: free,
    steps,
    max: lim.max,
    target: lim.target,
    floor: lim.floor,
  });
  // Still over or short: what's left is tagged images, volumes or cache they share, which Radar doesn't delete. The
  // lead hears once a day, with the breakdown, so it can file the cleanup or tell the person.
  const day = nowMs() - 24 * 3_600_000;
  if (over && !dockerOverSince(c.db, day))
    event(c.db, c.actor, "docker_over", null, { ...use, max: lim.max, free, floor: lim.floor, freed });
  return { before, after: use, freeBefore, freeAfter: free, steps, over };
}

/** Claims this machine's next check: true at most once every ten minutes, across processes. */
export function claimDockerCheck(db: Db, now = nowMs()): boolean {
  cursors.ensureZero(db, CLAIM);
  return cursors.setIfAtMost(db, CLAIM, now, now - EVERY_MS) === 1;
}

/** Checks Docker against the budget in a detached `radar pool docker --prune`, so the caller never waits on a prune.
 *  Does nothing when the budget is off or a check ran on this machine in the last ten minutes. */
export function dockerBudgetSoon(c: { db: Db; home: Home; budget?: Budget }, now = nowMs()): void {
  if (!dockerLimits(c.budget) || !claimDockerCheck(c.db, now)) return;
  try {
    dockerCheck.start(c.home);
  } catch {}
}

/** Why no work should start in a checkout here: Docker's free space is under the floor. Read at most once a minute
 *  (it starts a container); under the floor, it starts a prune too. Null when there's room or it can't tell. */
export function dockerRoom(c: { db: Db; home: Home; budget?: Budget }, now = nowMs()): string | null {
  const lim = dockerLimits(c.budget);
  if (!lim?.floor) return null;
  const last = dockerCheck.room;
  if (last && now - last.at < ROOM_MS) return last.why;
  const free = dockerCheck.free();
  const why =
    free !== null && free < lim.floor
      ? `Docker has ${gb(free)} free, under its ${gb(lim.floor)} floor (budget.dockerMinFreeGB): pruning, and no work starts in a checkout here until there's room`
      : null;
  dockerCheck.room = { at: now, why };
  if (why) dockerBudgetSoon(c, now);
  return why;
}

/** How the detached check starts, how free space is read (with `dockerRoom`'s last reading). Tests replace them: a
 *  real child outlives the test and recreates its temp home. */
export const dockerCheck = {
  start(home: Home): void {
    spawn(process.execPath, [BIN, "pool", "docker", "--prune"], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, RADAR_HOME: home.root, RADAR_PROFILE: home.profile },
    }).unref();
  },
  free: dockerFree,
  room: null as { at: number; why: string | null } | null,
};
