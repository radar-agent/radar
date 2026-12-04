// Whether a machine can ready a repo's checkouts: its setup, services and health check (src/pool/steps.ts). A step that
// fails rules that machine out for that repo, not the ticket: the ticket goes to another machine at once, and this one
// is tried again after a while (ten minutes, doubling to four hours). The next run there is the recheck; one that
// readies its checkout clears it. `radar machine recheck` clears it by hand.
import { type Db, event } from "../data/db.ts";
import * as repoHealth from "../data/tables/repo-health.ts";
import { local, nowMs } from "../lib/time.ts";

export type Health = { machine: string; repo: string; step: string; output: string; failures: number; at: number; retry_at: number };

const BASE_MS = 10 * 60_000;
const MAX_MS = 4 * 3_600_000;

/** Records a failed step on a machine for a repo; returns when it's tried again. */
export function markUnhealthy(db: Db, machine: string, repo: string, step: string, output: string, now = nowMs()): number {
  const prior = repoHealth.get(db, { machine, repo });
  const failures = (prior?.failures ?? 0) + 1;
  const retry = now + Math.min(BASE_MS * 2 ** (failures - 1), MAX_MS);
  repoHealth.insert(db, { machine, repo, step, output: output.slice(-8000), failures, at: now, retry_at: retry }, { or: "replace" });
  return retry;
}

/** A run readied its checkout on this machine: the repo is healthy there again. */
export function markHealthy(db: Db, machine: string, repo: string): void {
  if (repoHealth.remove(db, { machine, repo })) event(db, `machine:${machine}`, "setup_recovered", null, { machine, repo });
}

/** Why a machine can't take a repo's work now (its setup failed and it isn't time to try again), or null. */
export function unhealthy(db: Db, machine: string, repo: string, now = nowMs()): string | null {
  const h = repoHealth.get(db, { machine, repo });
  return h && h.retry_at > now
    ? `${repo}'s ${h.step} step failed on ${machine}; tried again after ${local(h.retry_at, "time")} (radar machine recheck ${machine})`
    : null;
}

export function healthRows(db: Db): Health[] {
  return repoHealth.list(db, {}, { order: [["at", "desc"]] });
}

/** `radar machine recheck <name> [<repo>]`: try it again now. */
export function recheck(db: Db, actor: string, machine: string, repo?: string): number {
  const changes = repo ? repoHealth.remove(db, { machine, repo }) : repoHealth.removeWhere(db, { machine });
  if (changes) event(db, actor, "setup_recheck", null, { machine, ...(repo ? { repo } : {}) });
  return changes;
}
