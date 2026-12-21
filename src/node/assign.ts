// Work handed to a worker machine, on the hub. The conductor claims the ticket as it does for a worker here, then
// records an assignment instead of opening a tab; the node picks it up on its next poll. One its machine stops taking
// work before picking up (offline, switched off, refused) goes back to the queue at no cost (`withdrawUnpicked`);
// fencing does the rest: a node holding a run whose claim moved on is told to stop.
import { type Db, event } from "../data/db.ts";
import { lastReleaseOfRun, machineBranches, machineRunsSince } from "../data/queries/node.ts";
import * as assignments from "../data/tables/assignments.ts";
import * as machines from "../data/tables/machines.ts";
import * as runTokens from "../data/tables/run-tokens.ts";
import * as workers from "../data/tables/workers.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { newRunToken } from "../machines/trust.ts";
import { git, gitMust } from "../pool/git.ts";
import { startRef } from "../pool/pool.ts";
import { findRepo, landing, type Repo } from "../pool/repos.ts";
import { getTicket, release, type Ticket } from "../tasks/tickets.ts";

/** The ref a node fetches its starting commit from. */
export const startRefName = (ticket: string) => `refs/radar/start/${ticket}`;

/** Hands a claimed ticket to a machine. For a repo ticket, the commit it starts from is chosen as a local worker's
 *  would be and published for the node to fetch. */
export function assign(c: { db: Db; log: Logger }, t: Ticket, epoch: number, machine: string, spendLimit: number | null = null): void {
  let sha: string | null = null;
  const repo = t.repo ? findRepo(c.db, t.repo) : null;
  if (repo) {
    sha = gitMust(repo.path, ["rev-parse", `${startRef(repo, t.base ?? repo.base, c.log)}^{commit}`]).trim();
    gitMust(repo.path, ["update-ref", startRefName(t.id), sha]);
  }
  assignments.insert(
    c.db,
    { ticket: t.id, epoch, machine, start_sha: sha ?? null, created_at: nowMs(), spend_limit: spendLimit ?? null },
    { or: "replace" },
  );
  event(c.db, "conductor", "assigned", t.id, {
    machine,
    epoch,
    ...(spendLimit !== null ? { spendLimit: Number(spendLimit.toFixed(4)) } : {}),
  });
}

/** Claims handed to a machine that no longer takes work and that it hasn't picked up: each goes back to the queue,
 *  costing the ticket no attempt (the machine's state, not the ticket, kept it from starting), so another machine can
 *  run it now instead of when its lease runs out. `why` says why a machine takes no work, or null when it does.
 *  Returns the tickets withdrawn. */
export function withdrawUnpicked(
  db: Db,
  actor: string,
  why: (machine: string) => string | null,
  policy: { maxAttempts: number; retryBaseMs: number },
  now = nowMs(),
): string[] {
  const out: string[] = [];
  for (const r of assignments.list(db, { picked_at: null })) {
    const reason = why(r.machine);
    if (!reason) continue;
    assignments.remove(db, { ticket: r.ticket, epoch: r.epoch });
    const t = getTicket(db, r.ticket);
    if (t?.status !== "in_progress" || !t.claimed_by || t.claim_epoch !== r.epoch) continue;
    release(db, actor, t.id, r.epoch, { to: "todo" }, policy, now);
    event(db, actor, "assignment_withdrawn", t.id, { machine: r.machine, epoch: r.epoch, why: reason });
    out.push(t.id);
  }
  return out;
}

/** What a node needs to start a run: the ticket, its repo's settings, where to start, and the run's own token. */
export type Assignment = {
  ticket: Ticket;
  epoch: number;
  token: string;
  route: string | null;
  /** Dollars this run may spend before the node stops it (what's left under its connection's cap, shared), or null. */
  spendLimit: number | null;
  /** `identity`: who commits, as your clone on the hub resolves it (your includeIf rules applied there). The node's copy
   *  points at the hub and lives elsewhere, so those rules can't apply on it. */
  repo:
    | (Omit<Repo, "path"> & {
        startSha: string | null;
        identity: { name: string | null; email: string | null };
        machinePool: number | null;
        machineSteps: Repo["steps"];
      })
    | null;
};

/** The commit identity git uses in a clone: whatever its config resolves to (repo config, includeIf, global). */
export function commitIdentity(repoPath: string): { name: string | null; email: string | null } {
  const get = (k: string) => {
    const r = git(repoPath, ["config", "--get", k]);
    return r.ok ? r.stdout.trim() || null : null;
  };
  return { name: get("user.name"), email: get("user.email") };
}

/** The assignments waiting for a machine, marked picked up (each is handed out once). */
export function pickUp(db: Db, machine: string): Assignment[] {
  const rows = assignments.list(db, { machine, picked_at: null }, { order: [["created_at", "asc"]] });
  const repoSettings = (machines.get(db, machine)?.repo_settings ?? {}) as Record<string, { pool_size?: number; steps?: Repo["steps"] }>;
  const out: Assignment[] = [];
  for (const r of rows) {
    assignments.patch(db, { ticket: r.ticket, epoch: r.epoch }, { picked_at: nowMs() });
    const t = getTicket(db, r.ticket);
    if (t?.status !== "in_progress" || !t.claimed_by || t.claim_epoch !== r.epoch) continue; // its claim moved on
    const repo = t.repo ? findRepo(db, t.repo) : null;
    const route = workers.get(db, { ticket: r.ticket, epoch: r.epoch })?.route ?? null;
    const { path: _path, ...settings } = repo ?? ({} as Repo);
    // How it lands, as the hub decides it (the ticket, its epic, its stream or its repo): the node has no streams or epics.
    const ticket = repo ? { ...t, land: landing(db, repo, t).land } : t;
    out.push({
      ticket,
      epoch: r.epoch,
      token: newRunToken(db, t.id, r.epoch, machine),
      route,
      spendLimit: r.spend_limit,
      repo: repo
        ? {
            ...settings,
            startSha: r.start_sha,
            identity: commitIdentity(repo.path),
            machinePool: repoSettings[repo.name]?.pool_size ?? null,
            machineSteps: repoSettings[repo.name]?.steps ?? {},
          }
        : null,
    });
  }
  return out;
}

/** Of the runs a node says it has, the ones it should stop: claimed again since, or released by anyone but the run's
 *  own worker (cancelled, reaped). A run whose worker handed the ticket back is wrapping up (its agent's last words,
 *  its usage, carrying the branch home) and is left to finish, for ten minutes at most, so it can report its end. */
export function stale(db: Db, running: { ticket: string; epoch: number }[], now = nowMs()): { ticket: string; epoch: number }[] {
  return running.filter((r) => {
    const t = getTicket(db, r.ticket);
    if (!t || t.claim_epoch !== r.epoch) return true;
    if (t.status === "in_progress" && t.claimed_by) return false;
    const rel = lastReleaseOfRun(db, r.ticket, r.epoch);
    return !(rel && rel.actor === `agent:worker-${r.ticket}` && now - rel.at < 10 * 60_000);
  });
}

/** After a run: forget its start ref and token. */
export function forgetRun(db: Db, ticket: string, epoch: number): void {
  const t = getTicket(db, ticket);
  const repo = t?.repo ? findRepo(db, t.repo) : null;
  if (repo) git(repo.path, ["update-ref", "-d", startRefName(ticket)]);
  runTokens.removeWhere(db, { ticket, epoch });
}

/** Where a run's uncommitted work goes when its node couldn't hand it back (cut off from the hub, or its daemon died):
 *  its own ref beside the ticket's branch, never the branch itself (another run may have taken the ticket since). */
export const salvageRef = (ticket: string, epoch: number) => `refs/radar/salvage/${ticket}/${epoch}`;

/** The refs a machine may push to the hub: the branches of the tickets it's working on now, and a salvage ref for each
 *  run it had in the last two weeks. */
export function pushableRefs(db: Db, machine: string): string[] {
  const branches = machineBranches(db, machine).map((b) => `refs/heads/${b}`);
  const runs = machineRunsSince(db, machine, nowMs() - 14 * 86_400_000).map((r) => salvageRef(r.ticket, r.epoch));
  return [...branches, ...runs];
}
