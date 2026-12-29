// Work the conductor does on each pass of its loop, after the tick, that modules add (src/lib/modules.ts). A job keeps
// its own pace (hourly, every few minutes) and returns quickly when it isn't due; one that throws is logged as
// `<name>_failed` and the loop goes on. The loop waits for none of them: one that waits on something outside (a service,
// a git host) returns a promise, runs beside the loop until it ends, and isn't started again before then. What it does
// between waits it does on this thread, so a job never makes a blocking request.
import { point } from "../lib/modules.ts";
import type { ConductorCtx } from "./conductor.ts";

export type ConductorJob = { name: string; run: (c: ConductorCtx) => void | Promise<void> };

export const CONDUCTOR_JOBS = point<ConductorJob>("conductor-jobs");

/** The jobs still running, by name. */
const going = new Map<string, Promise<void>>();

/** Starts a job unless it's still running; resolves when it ends, and never rejects. */
export function startJob(c: ConductorCtx, j: ConductorJob): Promise<void> {
  const had = going.get(j.name);
  if (had) return had;
  const failed = (e: unknown) => c.log.warn(`${j.name}_failed`, (e as Error).message);
  try {
    const r = j.run(c);
    if (!(r instanceof Promise)) return Promise.resolve();
    const p = r.catch(failed).finally(() => going.delete(j.name));
    going.set(j.name, p);
    return p;
  } catch (e) {
    failed(e);
    return Promise.resolve();
  }
}

/** Starts every module's job; resolves when all of them have ended. */
export const runJobs = async (c: ConductorCtx): Promise<void> => {
  await Promise.all(CONDUCTOR_JOBS.list().map((j) => startJob(c, j)));
};

/** Resolves when no job is running, or after `ms`. */
export async function jobsEnded(ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all(going.values()), new Promise((r) => (timer = setTimeout(r, ms)))]);
  clearTimeout(timer);
}
