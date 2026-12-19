// Machines: where workers run. `local` is this one, where the conductor, the lead, the UI and the database live; worker
// machines run `radar node` and connect to it. What shapes the work:
//   - max_workers caps how many workers run on the machine: this one is also held to maxWorkers; a worker machine's
//     are its own, on top of this one's (empty: as many as maxWorkers);
//   - enabled: off, nothing new starts on it;
//   - labels say what it has (`docker`, `gpu`, `postgres`); a ticket labelled `needs:<label>` runs only where it is;
//   - RAM, VRAM and CPUs are detected where they can be, and you can describe them (a GPU Radar can't see).
import { execFileSync } from "node:child_process";
import { cpus, freemem, hostname, totalmem } from "node:os";
import { type Actor, type Db, event } from "../data/db.ts";
import { machineRunning, runningByMachine } from "../data/queries/machines.ts";
import * as machines from "../data/tables/machines.ts";
import * as repos from "../data/tables/repos.ts";
import { adapterOf, harnessLabel } from "../harness/registry.ts";
import { accountOf, type Route } from "../harness/routes.ts";
import type { Home } from "../lib/home.ts";
import { point } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { type Step, type StepName, validateSteps } from "../pool/steps.ts";

export type Machine = {
  name: string;
  kind: "local" | "node";
  host: string | null;
  enabled: boolean;
  /** Most workers at once here; null: maxWorkers. A worker machine's are on top of this one's (`machineCap`). */
  max_workers: number | null;
  cpus: number | null;
  ram_gb: number | null;
  vram_gb: number | null;
  gpu: string | null;
  labels: string[];
  notes: string;
  created_at: number;
  updated_at: number;
  /** A worker machine that has joined and was heard from in the last two minutes (this one always is). */
  online: boolean;
  /** The harnesses it has installed, as it last said (null for this one: ask the registry). */
  harnesses: string[] | null;
  /** Its connections, by key (`pi/openrouter`), as it last said: whether each is set up there, and for a server it
   *  runs, the models it has. Null for this one, or a node that hasn't said. */
  connections: Record<string, NodeConnection> | null;
  /** The Radar version a worker machine last reported (null for this one). */
  version: string | null;
  /** Why the hub gives this machine no work (it runs another version of Radar), or null. */
  refused: string | null;
  /** Settings for each repo on this machine, by repo name: its pool size there (the hub's own for this one). */
  repos: Record<string, MachineRepo>;
};

/** What a machine sets for one repo: its pool size and checkout steps there. */
export type MachineRepo = { pool_size?: number; steps?: Partial<Record<StepName, Step>> };

export type NodeConnection = { ready: boolean; why: string | null; custom: boolean; models?: string[] };
/** What a worker machine reports on every poll. */
export type NodeOffers = { harnesses: string[]; connections?: Record<string, NodeConnection> };

/** Why a worker machine can't run a configuration, or null when it can: its harness must be installed there, and its
 *  connection set up there (logged in, its key in place, its server up and offering the model) unless the hub supplies
 *  it (an API key from the hub's vault, sent with each run). This machine is judged elsewhere (the registry). */
export function nodeCanRun(m: Pick<Machine, "name" | "harnesses" | "connections">, r: Route): string | null {
  if (m.harnesses === null) return null;
  if (!m.harnesses.includes(r.harness)) return `${harnessLabel(r.harness)} isn't installed on ${m.name}`;
  if (!r.connection) return null;
  if (adapterOf(r.harness)?.hubSecret(r.connection)) return null;
  const key = accountOf(r);
  const cn = m.connections?.[key];
  if (!cn) return `${m.name} hasn't said it has ${key} (radar node run there reports it)`;
  if (!cn.ready) return `${key} isn't set up on ${m.name}${cn.why ? ` (${cn.why})` : ""}`;
  if (cn.custom && r.model && cn.models && !cn.models.includes(r.model))
    return `${m.name}'s ${r.connection} server doesn't have ${r.model}`;
  return null;
}

/** The configurations a worker machine has on servers it runs itself (`pi/llamacpp/local`): models the hub's own
 *  discovery can't see, so `radar machine list` and the lead's models brief name them from what the machine said. */
export function nodeModels(m: Pick<Machine, "connections">): string[] {
  return Object.entries(m.connections ?? {}).flatMap(([key, cn]) =>
    cn.custom && cn.ready ? (cn.models ?? []).map((x) => `${key}/${x}`) : [],
  );
}

/** How long a worker machine may go unheard before no new work goes to it (it polls every 20 s). */
export const ONLINE_MS = 2 * 60_000;

export class MachineError extends Error {
  override name = "MachineError";
}

export const LOCAL = "local";
const NEEDS = /^needs:([a-z0-9][a-z0-9-]*)$/;

const fromRow = (r: machines.MachineRow): Machine => ({
  name: String(r.name),
  kind: r.kind === "node" ? "node" : "local",
  host: r.host == null ? null : String(r.host),
  enabled: Boolean(r.enabled),
  max_workers: r.max_workers == null ? null : Number(r.max_workers),
  cpus: r.cpus == null ? null : Number(r.cpus),
  ram_gb: r.ram_gb == null ? null : Number(r.ram_gb),
  vram_gb: r.vram_gb == null ? null : Number(r.vram_gb),
  gpu: r.gpu == null ? null : String(r.gpu),
  labels: r.labels ?? [],
  notes: String(r.notes ?? ""),
  created_at: Number(r.created_at),
  updated_at: Number(r.updated_at),
  online: r.kind !== "node" || (Boolean(r.token_hash) && Number(r.last_seen ?? 0) > nowMs() - ONLINE_MS),
  harnesses: r.kind === "node" ? (offersOf(r).harnesses ?? []) : null,
  connections: r.kind === "node" ? (offersOf(r).connections ?? null) : null,
  version: r.version == null ? null : String(r.version),
  refused: r.refused == null ? null : String(r.refused),
  repos: (r.repo_settings ?? {}) as Record<string, MachineRepo>,
});
const offersOf = (r: machines.MachineRow) => (r.offers ?? {}) as Partial<NodeOffers>;

let gpuSeen: { gpu: string | null; vram: number | null } | null = null;
/** What this machine has, as far as it can tell: CPUs and memory always; a GPU from nvidia-smi or macOS (asked once). */
export function detectLocal(): {
  cpus: number;
  ram_gb: number;
  free_gb: number;
  gpu: string | null;
  vram_gb: number | null;
  hostname: string;
} {
  const g = gpuSeen ?? (gpuSeen = detectGpu());
  return {
    cpus: cpus().length,
    ram_gb: Math.round(totalmem() / 2 ** 30),
    free_gb: Math.round(freemem() / 2 ** 30),
    gpu: g.gpu,
    vram_gb: g.vram,
    hostname: hostname(),
  };
}

function detectGpu(): { gpu: string | null; vram: number | null } {
  if (process.env.RADAR_NO_GPU_PROBE) return { gpu: null, vram: null };
  let gpu: string | null = null;
  let vram: number | null = null;
  try {
    const out = execFileSync("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split("\n");
    gpu = out.map((l) => l.split(",")[0]?.trim()).join(", ");
    vram = Math.round(out.reduce((n, l) => n + Number(l.split(",")[1] ?? 0), 0) / 1024);
  } catch {
    if (process.platform === "darwin") {
      try {
        const sp = execFileSync("system_profiler", ["SPDisplaysDataType"], {
          encoding: "utf8",
          timeout: 8000,
          stdio: ["ignore", "pipe", "ignore"],
        });
        gpu = /Chipset Model:\s*(.+)/.exec(sp)?.[1]?.trim() ?? null;
        // Apple silicon shares its memory with the GPU: models can use most of it.
        if (gpu && /Apple M/.test(gpu)) vram = null;
      } catch {}
    }
  }
  return { gpu, vram };
}

/** The machines, `local` first; `local` is made (with what's detected) the first time it's asked for. */
export function listMachines(db: Db): Machine[] {
  if (!machines.exists(db, { name: LOCAL })) {
    const d = detectLocal();
    const now = nowMs();
    machines.insertLocal(db, LOCAL, d.cpus, d.ram_gb, d.vram_gb, d.gpu, now, now);
  }
  return machines.listLocalFirst(db).map(fromRow);
}

export function getMachine(db: Db, name: string): Machine | null {
  return listMachines(db).find((m) => m.name === name) ?? null;
}

export type MachinePatch = Partial<Pick<Machine, "enabled" | "max_workers" | "cpus" | "ram_gb" | "vram_gb" | "gpu" | "labels" | "notes">>;
const PATCHABLE: (keyof MachinePatch)[] = ["enabled", "max_workers", "cpus", "ram_gb", "vram_gb", "gpu", "labels", "notes"];

export function patchMachine(db: Db, actor: Actor, name: string, p: MachinePatch): Machine {
  const m = getMachine(db, name);
  if (!m) throw new MachineError(`no machine ${name} (radar machine list)`);
  for (const k of Object.keys(p))
    if (!PATCHABLE.includes(k as keyof MachinePatch)) throw new MachineError(`can't change machine field ${k}`);
  if (p.max_workers != null && (!Number.isInteger(p.max_workers) || p.max_workers < 0 || p.max_workers > 64))
    throw new MachineError("max_workers is 0..64 (empty: the global maxWorkers)");
  for (const k of ["cpus", "ram_gb", "vram_gb"] as const)
    if (p[k] != null && !(Number(p[k]) >= 0)) throw new MachineError(`${k} is a number`);
  if (p.labels && !p.labels.every((l) => /^[a-z0-9][a-z0-9-]{0,30}$/.test(l)))
    throw new MachineError("labels are short lowercase words: docker, gpu, postgres");
  const changes: Record<string, [unknown, unknown]> = {};
  for (const k of PATCHABLE) if (k in p && JSON.stringify(m[k]) !== JSON.stringify(p[k])) changes[k] = [m[k], p[k]];
  if (!Object.keys(changes).length) return m;
  const keys = Object.keys(changes);
  machines.patch(db, name, {
    ...Object.fromEntries(
      keys.map((k) => {
        const v = p[k as keyof MachinePatch];
        return [k, typeof v === "boolean" ? (v ? 1 : 0) : v];
      }),
    ),
    updated_at: nowMs(),
  });
  event(db, actor, "machine_updated", null, { machine: name, changes });
  return getMachine(db, name) as Machine;
}

/** Worker machines going offline or coming back, as events the lead hears (each change once). A machine is offline
 *  when it hasn't polled for ONLINE_MS; its runs come back to the queue when their leases lapse. */
export function noteMachineChanges(db: Db, now = nowMs()): void {
  const rows = machines.joinedNodes(db);
  for (const r of rows) {
    const online = Number(r.last_seen ?? 0) > now - ONLINE_MS;
    if (r.noted_online !== null && Boolean(r.noted_online) === online) continue;
    machines.patch(db, r.name, { noted_online: online ? 1 : 0 });
    if (r.noted_online === null && online) continue; // its first poll after joining: machine_joined said so
    const runs = machineRunning(db, r.name);
    event(db, `machine:${r.name}`, online ? "machine_online" : "machine_offline", null, { machine: r.name, runs, last_seen: r.last_seen });
  }
}

/** Sets one repo's settings on a worker machine (`radar machine set <name> --pool web=3`); null clears one. */
export function setMachineRepo(
  db: Db,
  actor: Actor,
  name: string,
  repo: string,
  p: { [K in keyof MachineRepo]?: MachineRepo[K] | null },
): Machine {
  const m = getMachine(db, name);
  if (!m) throw new MachineError(`no machine ${name} (radar machine list)`);
  if (m.kind === "local")
    throw new MachineError(`${name} is this machine: its repos' settings are the repo's own (radar patch repo ${repo} --pool-size N)`);
  if (!repos.exists(db, { name: repo })) throw new MachineError(`no repo ${repo} (radar repo list)`);
  if (p.pool_size != null && (!Number.isInteger(p.pool_size) || p.pool_size < 1 || p.pool_size > 64))
    throw new MachineError("a pool size is 1..64 checkouts");
  if (p.steps) {
    try {
      validateSteps(p.steps);
    } catch (e) {
      throw new MachineError((e as Error).message);
    }
  }
  const next: MachineRepo = { ...m.repos[repo] };
  if (p.pool_size === null) delete next.pool_size;
  else if (p.pool_size !== undefined) next.pool_size = p.pool_size;
  if (p.steps === null) delete next.steps;
  else if (p.steps !== undefined) next.steps = p.steps;
  if (next.steps && !Object.keys(next.steps).length) delete next.steps;
  const settings = { ...m.repos, [repo]: next };
  if (!Object.keys(next).length) delete settings[repo];
  machines.patch(db, name, { repo_settings: settings, updated_at: nowMs() });
  event(db, actor, "machine_updated", null, { machine: name, changes: { [`repos.${repo}`]: [m.repos[repo] ?? null, next] } });
  return getMachine(db, name) as Machine;
}

/** The labels a ticket needs from its machine (`needs:<label>`). */
export const needsOf = (t: { labels: string[] }) => t.labels.map((l) => NEEDS.exec(l)?.[1]).filter((x): x is string => Boolean(x));

/** Workers running on each machine now. */
export function runningOn(db: Db): Map<string, number> {
  return new Map(runningByMachine(db).map((r) => [r.machine, r.n]));
}

/** How many workers a machine runs at once. This one: maxWorkers, or less if its own max_workers says. A worker
 *  machine: its own max_workers (empty: as many as maxWorkers), on top of this one's, not out of them. */
export function machineCap(m: Pick<Machine, "kind" | "max_workers">, maxWorkers: number): number {
  return m.kind === "node" ? (m.max_workers ?? maxWorkers) : Math.min(m.max_workers ?? maxWorkers, maxWorkers);
}

/** Rules modules add on where a ticket may run: why `m` can't take it, or null. `home`: Radar's home on the hub. */
export const PLACEMENT_RULES = point<(home: Home, t: { labels: string[]; role?: string | null }, m: Machine) => string | null>("placement");

/** Why the placement rules keep `t` off `m`, or null. A rule that throws is passed over. */
export function placementRuledOut(home: Home, t: { labels: string[]; role?: string | null }, m: Machine): string | null {
  for (const r of PLACEMENT_RULES.list()) {
    try {
      const why = r(home, t, m);
      if (why) return why;
    } catch {}
  }
  return null;
}

/** Why a machine takes no new work now (not connected, switched off, refused by the hub), or null when it does. */
export function noWork(m: Pick<Machine, "name" | "online" | "enabled" | "refused">): string | null {
  if (!m.online) return `${m.name} isn't connected (radar node run on it)`;
  if (!m.enabled) return `${m.name} is switched off`;
  if (m.refused) return `${m.name} gets no work: ${m.refused}`;
  return null;
}

/** How many workers each machine may run at once, this one first, and why a machine that gets no work gets none (its
 *  cap is then 0). With no machine recorded for this one, it runs maxWorkers. What the conductor fills and the lead's
 *  briefing names. */
export function workerCaps(machines: Machine[], maxWorkers: number): { name: string; local: boolean; cap: number; off: string | null }[] {
  const here = machines.filter((m) => m.kind !== "node");
  const rows = (here.length ? here : [null]).map((m) => {
    const off = m ? noWork(m) : null;
    return { name: m?.name ?? "local", local: true, cap: off ? 0 : m ? machineCap(m, maxWorkers) : maxWorkers, off };
  });
  for (const m of machines.filter((x) => x.kind === "node")) {
    const off = noWork(m);
    rows.push({ name: m.name, local: false, cap: off ? 0 : machineCap(m, maxWorkers), off });
  }
  return rows;
}

/** Where a ticket can run now: an enabled machine that's online, with room and every label the ticket needs. The
 *  machine that ran it last first (its checkout, install and services are warm), then this one, then worker machines
 *  (src/node/) in name order. */
export function placeTicket(
  machines: Machine[],
  t: { labels: string[]; last_machine?: string | null },
  running: Map<string, number>,
  globalMax: number,
  ruledOut: (m: Machine) => string | null = () => null,
): { machine: Machine } | { machine: null; why: string } {
  const needs = needsOf(t);
  const reasons: string[] = [];
  const last = machines.find((m) => m.name === t.last_machine);
  for (const m of last ? [last, ...machines.filter((x) => x !== last)] : machines) {
    const off = noWork(m);
    if (off) {
      reasons.push(off);
      continue;
    }
    const out = ruledOut(m);
    if (out) {
      reasons.push(out);
      continue;
    }
    const missing = needs.filter((n) => !m.labels.includes(n));
    if (missing.length) {
      reasons.push(`${m.name} doesn't have ${missing.join(", ")}`);
      continue;
    }
    const cap = machineCap(m, globalMax);
    if ((running.get(m.name) ?? 0) >= cap) {
      reasons.push(`${m.name} is running its ${cap} worker(s)`);
      continue;
    }
    return { machine: m };
  }
  return { machine: null, why: reasons.join("; ") || "no machine" };
}

/** When a machine was last heard from, and the harnesses it offers (`radar machine list`). */
export function machineSeen(db: Db, name: string): { lastSeen: number | null; harnesses: string[] } {
  const row = machines.get(db, name) as machines.MachineRow;
  return { lastSeen: row.last_seen, harnesses: row.offers?.harnesses ?? [] };
}
