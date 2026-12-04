// Machine vitals: how each machine is doing, for the Machines page (docs/plans/insights.md, "Fleet health"). The hub
// samples itself; each worker machine samples itself and sends the same numbers with every poll (its heartbeat to the
// hub, every 20 s). All of it is code, read from the OS: CPU (between two samples), memory, the disk Radar's home is on,
// load, uptime, and Docker's disk against its budget as the last Docker check read it (src/pool/docker.ts: `docker
// system df` takes seconds, so it's never run for a sample).
//
// Disk is a hard constraint (AGENTS.md), so only the latest sample is kept, one row per machine updated in place, with
// a short rolling window for the sparklines: at most SPARK_MAX points, one a minute (an hour), a few kilobytes at most.
import { spawnSync } from "node:child_process";
import { statfsSync } from "node:fs";
import { cpus, freemem, loadavg, totalmem, uptime } from "node:os";
import type { Db } from "../data/db.ts";
import { recentDockerPrunes } from "../data/queries/machines.ts";
import * as machineVitals from "../data/tables/machine-vitals.ts";
import { type Budget, DEFAULT_BUDGET } from "../lib/hygiene.ts";
import { nowMs } from "../lib/time.ts";

/** Docker's disk as the last check read it: what it uses, what's free on its own disk (null: it couldn't tell), the
 *  budget's max and floor, and when. */
export type DockerReading = { used: number; free: number | null; max: number; floor: number; at: number };
export type Prune = { at: number; freed: number; before: number; after: number };

export type Vitals = {
  at: number;
  /** Percent busy across all cores since the previous sample; null on a process's first sample. */
  cpu: number | null;
  cores: number;
  mem: { used: number; total: number };
  /** The filesystem Radar's home (and its checkouts) is on; `min` is the budget's free floor (budget.minFreeGiB). */
  disk: { used: number; total: number; free: number; min: number } | null;
  load: [number, number, number];
  /** Seconds since the machine booted. */
  uptime: number;
  docker: DockerReading | null;
  /** The last few Docker prunes (the budget at work), newest first. */
  prunes: Prune[];
};

/** One point of a sparkline: when, CPU %, memory %, disk %. */
export type SparkPoint = [number, number | null, number, number | null];

export const SPARK_MAX = 60;
export const SPARK_EVERY_MS = 60_000;
/** The hub samples itself at most this often (the UI and the conductor both ask). */
export const SAMPLE_EVERY_MS = 20_000;
const PRUNES = 5;

let prevCpu: { idle: number; total: number } | null = null;
const cpuTimes = () => {
  let idle = 0;
  let total = 0;
  for (const c of cpus()) {
    idle += c.times.idle;
    total += c.times.idle + c.times.user + c.times.sys + c.times.nice + c.times.irq;
  }
  return { idle, total };
};

/** Percent of the CPU busy since the last call; null the first time (there's nothing to compare with). */
function cpuBusy(): number | null {
  const now = cpuTimes();
  const prev = prevCpu;
  prevCpu = now;
  if (!prev || now.total <= prev.total) return null;
  return Math.round((1 - (now.idle - prev.idle) / (now.total - prev.total)) * 1000) / 10;
}

/** Memory in use. On macOS os.freemem() counts only free pages, so nearly all memory looks used: there, what's
 *  available is free + inactive + speculative + purgeable pages (vm_stat), as Activity Monitor counts it. */
function memUsed(): { used: number; total: number } {
  const total = totalmem();
  if (process.platform === "darwin") {
    try {
      const out = spawnSync("vm_stat", [], { encoding: "utf8", timeout: 2000 }).stdout ?? "";
      const page = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 4096);
      const pages = (k: string) => Number(new RegExp(`Pages ${k}:\\s+(\\d+)`).exec(out)?.[1] ?? 0);
      const avail = (pages("free") + pages("inactive") + pages("speculative") + pages("purgeable")) * page;
      if (avail > 0 && avail < total) return { used: total - avail, total };
    } catch {}
  }
  return { used: Math.max(0, total - freemem()), total };
}

function diskOf(path: string, b: Budget): Vitals["disk"] {
  try {
    const s = statfsSync(path);
    const total = s.blocks * s.bsize;
    return {
      total,
      used: Math.max(0, (s.blocks - s.bfree) * s.bsize),
      free: s.bavail * s.bsize,
      min: (b.minFreeGiB ?? DEFAULT_BUDGET.minFreeGiB) * 2 ** 30,
    };
  } catch {
    return null;
  }
}

/** This machine's vitals now. `db` is this machine's own database (a worker machine's is its own): its last Docker
 *  reading and prunes come from there. */
export function sampleVitals(db: Db, homeRoot: string, budget: Budget | undefined, now = nowMs()): Vitals {
  const b = budget ?? DEFAULT_BUDGET;
  const l = loadavg();
  return {
    at: now,
    cpu: cpuBusy(),
    cores: cpus().length,
    mem: memUsed(),
    disk: diskOf(homeRoot, b),
    load: [round2(l[0] ?? 0), round2(l[1] ?? 0), round2(l[2] ?? 0)],
    uptime: Math.round(uptime()),
    docker: dockerReading(db),
    prunes: recentPrunes(db, now),
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The Docker check's last reading on this machine (written by noteDocker). */
export function dockerReading(db: Db): DockerReading | null {
  const r = machineVitals.get(db, "local");
  if (!r?.docker) return null;
  try {
    return JSON.parse(r.docker) as DockerReading;
  } catch {
    return null;
  }
}

/** Records what a Docker check read (src/pool/docker.ts), for this machine's next sample. */
export function noteDocker(db: Db, d: DockerReading): void {
  machineVitals.upsertLocalDocker(db, d.at, JSON.stringify(d));
}

function recentPrunes(db: Db, now: number): Prune[] {
  const rows = recentDockerPrunes(db, now - 7 * 86_400_000, PRUNES);
  return rows.flatMap((r) => {
    try {
      const p = JSON.parse(r.payload) as { freed?: number; before?: number; after?: number };
      return [{ at: r.at, freed: Number(p.freed ?? 0), before: Number(p.before ?? 0), after: Number(p.after ?? 0) }];
    } catch {
      return [];
    }
  });
}

const num = (v: unknown, lo = 0, hi = Number.MAX_SAFE_INTEGER): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null;

/** A sample as it arrived from a worker machine, kept to the shape and sizes above (it's another machine's word). */
export function cleanVitals(v: unknown, now = nowMs()): Vitals | null {
  if (!v || typeof v !== "object") return null;
  const x = v as Record<string, unknown>;
  const mem = x.mem as Record<string, unknown> | undefined;
  const disk = x.disk as Record<string, unknown> | null | undefined;
  const load = Array.isArray(x.load) ? x.load : [];
  const d = x.docker as Record<string, unknown> | null | undefined;
  const total = num(mem?.total);
  if (!total) return null;
  return {
    at: now,
    cpu: num(x.cpu, 0, 100),
    cores: num(x.cores, 0, 4096) ?? 0,
    mem: { used: num(mem?.used, 0, total) ?? 0, total },
    disk:
      disk && num(disk.total)
        ? { total: num(disk.total) as number, used: num(disk.used) ?? 0, free: num(disk.free) ?? 0, min: num(disk.min) ?? 0 }
        : null,
    load: [num(load[0]) ?? 0, num(load[1]) ?? 0, num(load[2]) ?? 0],
    uptime: num(x.uptime) ?? 0,
    docker:
      d && num(d.used) !== null
        ? { used: num(d.used) as number, free: num(d.free), max: num(d.max) ?? 0, floor: num(d.floor) ?? 0, at: num(d.at) ?? now }
        : null,
    prunes: (Array.isArray(x.prunes) ? x.prunes : []).slice(0, PRUNES).flatMap((p) => {
      const q = p as Record<string, unknown>;
      const at = num(q?.at);
      return at ? [{ at, freed: num(q.freed) ?? 0, before: num(q.before) ?? 0, after: num(q.after) ?? 0 }] : [];
    }),
  };
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

/** Stores a machine's latest sample in place, and adds a sparkline point when the last is a minute old (the window
 *  keeps the newest SPARK_MAX). */
export function recordVitals(db: Db, machine: string, v: Vitals): void {
  const prior = machineVitals.get(db, machine);
  let spark: SparkPoint[] = [];
  try {
    spark = JSON.parse(prior?.spark ?? "[]") as SparkPoint[];
  } catch {}
  const last = spark.at(-1);
  if (!last || v.at - last[0] >= SPARK_EVERY_MS)
    spark = [...spark, [v.at, v.cpu, pct(v.mem.used, v.mem.total), v.disk ? pct(v.disk.used, v.disk.total) : null] as SparkPoint].slice(
      -SPARK_MAX,
    );
  machineVitals.upsertSample(db, machine, v.at, JSON.stringify(v), JSON.stringify(spark));
}

/** Samples this machine (the hub) and stores it, at most once every SAMPLE_EVERY_MS. Never throws. */
export function sampleHubSoon(db: Db, homeRoot: string, budget: Budget | undefined, now = nowMs()): void {
  try {
    const r = machineVitals.get(db, "local");
    // A row that only holds the Docker reading (sample '{}') hasn't been sampled yet.
    if (r && r.sample !== "{}" && now - r.at < SAMPLE_EVERY_MS && now >= r.at) return;
    recordVitals(db, "local", sampleVitals(db, homeRoot, budget, now));
  } catch {}
}

export type MachineVitals = { sample: Vitals | null; spark: SparkPoint[] };

/** Every machine's latest sample and its sparkline. */
export function allVitals(db: Db): Map<string, MachineVitals> {
  const rows = machineVitals.list(db);
  return new Map(
    rows.map((r) => {
      let sample: Vitals | null = null;
      let spark: SparkPoint[] = [];
      try {
        const s = JSON.parse(r.sample) as Partial<Vitals>;
        sample = s.mem ? (s as Vitals) : null;
        spark = JSON.parse(r.spark) as SparkPoint[];
      } catch {}
      return [r.machine, { sample, spark }];
    }),
  );
}

/** Why a machine that's online needs a look, from its vitals: CPU or memory nearly full, its disk under the budget's
 *  floor, Docker over its budget or short of room. Empty when it's fine. */
export function vitalAlerts(v: Vitals | null): string[] {
  if (!v) return [];
  const out: string[] = [];
  if (v.cpu !== null && v.cpu >= 95) out.push(`CPU at ${Math.round(v.cpu)}%`);
  const m = pct(v.mem.used, v.mem.total);
  if (m >= 95) out.push(`memory at ${Math.round(m)}%`);
  if (v.disk && v.disk.free < v.disk.min) out.push(`disk has ${gib(v.disk.free)} free, under the ${gib(v.disk.min)} floor`);
  if (v.docker?.max && v.docker.used > v.docker.max) out.push(`Docker uses ${gb(v.docker.used)} of its ${gb(v.docker.max)} budget`);
  if (v.docker && v.docker.free !== null && v.docker.floor && v.docker.free < v.docker.floor)
    out.push(`Docker has ${gb(v.docker.free)} free, under its ${gb(v.docker.floor)} floor`);
  return out;
}

const gib = (b: number) => `${(b / 2 ** 30).toFixed(1)} GiB`;
const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;
