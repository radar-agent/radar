// The processes a run left: anything still running with the run's RADAR_TICKET and RADAR_EPOCH in its environment. An
// agent's shell passes its environment to everything it starts (a dev server, a watcher, a browser for tests), and
// those outlive the agent when they're backgrounded or start a session of their own, so the environment, not the
// process tree or group, is what ties a process to its run. Only this user's processes are read, and on macOS not the
// system's own binaries (/bin, /usr/bin), whose environment it doesn't show.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

export type RunProcess = { pid: number; ppid: number; ticket: string; epoch: number; command: string };

const TICKET = /(?:^|[\s\0])RADAR_TICKET=([^\s\0]+)/;
const EPOCH = /(?:^|[\s\0])RADAR_EPOCH=(\d+)/;

/** A process's run from its environment (and, on macOS, its command line before it), or null when it has none. */
export function runOf(env: string): { ticket: string; epoch: number } | null {
  const t = TICKET.exec(env)?.[1];
  const e = EPOCH.exec(env)?.[1];
  return t && e ? { ticket: t, epoch: Number(e) } : null;
}

/** `ps -axwwE -o pid=,ppid=,command=` (macOS: each command line followed by its environment) as processes with a run. */
export function parsePs(out: string): RunProcess[] {
  const procs: RunProcess[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const run = runOf(m[3] as string);
    if (!run) continue;
    const command = (m[3] as string).split(/\s+[A-Z_][A-Z0-9_]*=/)[0]?.trim() ?? "";
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), ...run, command });
  }
  return procs;
}

function fromProc(): RunProcess[] {
  const procs: RunProcess[] = [];
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const run = runOf(readFileSync(`/proc/${d}/environ`, "latin1"));
      if (!run) continue;
      const ppid = Number(/^PPid:\s*(\d+)/m.exec(readFileSync(`/proc/${d}/status`, "utf8"))?.[1] ?? 0);
      const command = readFileSync(`/proc/${d}/cmdline`, "utf8").replace(/\0+$/, "").replace(/\0/g, " ");
      procs.push({ pid: Number(d), ppid, ...run, command });
    } catch {}
  }
  return procs;
}

/** Every process of this user's with a run's environment, or [] where that can't be read. */
export function runProcesses(): RunProcess[] {
  try {
    if (process.platform === "linux") return fromProc();
    const r = spawnSync("ps", ["-axwwE", "-o", "pid=,ppid=,command="], { encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? parsePs(r.stdout ?? "") : [];
  } catch {
    return [];
  }
}

/** This process and the ones above it: never stopped, though a worker carries its own run's environment. */
export function selfAndAncestors(all: { pid: number; ppid: number }[] = []): Set<number> {
  const parent = new Map(all.map((p) => [p.pid, p.ppid]));
  const out = new Set<number>([process.pid, process.ppid]);
  let at = process.ppid;
  for (let i = 0; i < 64 && parent.has(at); i++) {
    at = parent.get(at) as number;
    out.add(at);
  }
  return out;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Stops `procs` (SIGTERM, then SIGKILL for any still running after `graceMs`), never this process or its ancestors.
 *  Returns the ones it signalled. */
export async function stopProcesses(procs: RunProcess[], graceMs = 3000): Promise<RunProcess[]> {
  const spare = selfAndAncestors();
  const targets = procs.filter((p) => !spare.has(p.pid) && p.pid > 1);
  for (const p of targets)
    try {
      process.kill(p.pid, "SIGTERM");
    } catch {}
  if (!targets.length) return targets;
  const until = performance.now() + graceMs;
  while (performance.now() < until && targets.some((p) => alive(p.pid))) await new Promise((r) => setTimeout(r, 100));
  for (const p of targets)
    if (alive(p.pid))
      try {
        process.kill(p.pid, "SIGKILL");
      } catch {}
  return targets;
}

/** What a run left still running: its processes, but not this one or those above it. */
export function leftBy(ticket: string, epoch: number, all = runProcesses()): RunProcess[] {
  const spare = selfAndAncestors(all);
  return all.filter((p) => p.ticket === ticket && p.epoch === epoch && !spare.has(p.pid));
}

/** Stops what runs that are over left running: `over` says whether a run has ended (and long enough ago that its worker
 *  had its chance to stop them itself). Returns what it stopped. */
export async function sweepRunProcesses(over: (ticket: string, epoch: number) => boolean): Promise<RunProcess[]> {
  const all = runProcesses();
  const spare = selfAndAncestors(all);
  const verdict = new Map<string, boolean>();
  const ended = (p: RunProcess) => {
    const k = `${p.ticket}#${p.epoch}`;
    if (!verdict.has(k)) verdict.set(k, over(p.ticket, p.epoch));
    return verdict.get(k) as boolean;
  };
  return stopProcesses(all.filter((p) => !spare.has(p.pid) && ended(p)));
}
