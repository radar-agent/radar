// Work the conductor does on each pass of its loop, after the tick, that modules add (src/lib/modules.ts). A job keeps
// its own pace (hourly, every few minutes) and returns quickly when it isn't due; one that throws is logged as
// `<name>_failed` and the loop goes on.
import { point } from "../lib/modules.ts";
import type { ConductorCtx } from "./conductor.ts";

export type ConductorJob = { name: string; run: (c: ConductorCtx) => void | Promise<void> };

export const CONDUCTOR_JOBS = point<ConductorJob>("conductor-jobs");

export async function runJobs(c: ConductorCtx): Promise<void> {
  for (const j of CONDUCTOR_JOBS.list()) {
    try {
      await j.run(c);
    } catch (e) {
      c.log.warn(`${j.name}_failed`, (e as Error).message);
    }
  }
}
