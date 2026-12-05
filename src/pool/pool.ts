// The checkout pool: a fixed number of reusable worktrees ("slots") per repo. This is the part that keeps Radar from
// filling a disk.
//
// Invariants (each has a test in test/pool.test.ts):
//   1. A repo never has more slots than its pool_size. A slot is created only when every existing slot is busy and
//      the repo is under its size; otherwise a lease waits (PoolFull), it never makes another copy.
//   2. The lease is recorded in the database before anything touches the disk, and every failure after that hands
//      the slot back (free, or broken with the reason). Nothing is ever orphaned: a borrow outside a run records its
//      process, and one whose process died is given back by the conductor (reclaimBorrowed).
//   3. A ticket's branch is fixed at its first claim (`radar/<id>`) and never renamed: a retry reuses its branch.
//   4. Dependencies are installed only when the slot's lockfile fingerprint changes; ignored files (node_modules,
//      build caches, target/) survive from task to task because 99% of them are the same.
//   5. Releasing a slot never deletes work: anything uncommitted becomes a WIP commit on the ticket's branch, and the
//      slot detaches from the branch so it's free for the next ticket.
//   6. Slots are deleted only by an explicit `shrink`: renamed into trash (instant, same volume), then removed in the
//      foreground with throttled I/O.
//   7. Every disk-changing step first checks the disk budget (free space and free inodes).
import { loadRole } from "../roles/roles.ts";

const loadRoleSafe = (home: Home, name: string) => {
  try {
    return loadRole(home, name);
  } catch {
    return null;
  }
};

import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Db, event, tx } from "../data/db.ts";
import { openTicketIdsInRepo } from "../data/queries/pool.ts";
import * as repos from "../data/tables/repos.ts";
import * as slots from "../data/tables/slots.ts";
import * as tickets from "../data/tables/tickets.ts";
import type { Home } from "../lib/home.ts";
import { budgetProblem, DEFAULT_BUDGET, excludeFromIndexing } from "../lib/hygiene.ts";
import { pidAlive, withLock } from "../lib/lock.ts";
import type { Logger } from "../lib/log.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";
import { checkoutShares, checkStreams, listStreams, streamOf } from "../tasks/streams.ts";
import { mustGet } from "../tasks/tickets.ts";
import { type PoolCtx, PoolError } from "./ctx.ts";
import { dockerBudgetSoon } from "./docker.ts";
import { commonDir, currentBranch, dirtyPaths, git, gitMust, refExists, worktrees } from "./git.ts";
import { installEnv, isAuthFailure } from "./registries.ts";
import { getRepo, listRepos, type Repo, type RepoPatch, toplevel, validateRepo } from "./repos.ts";
import { stepEnv, stopStacksIn, teardown } from "./steps.ts";

export { type PoolCtx, PoolError } from "./ctx.ts";
export { addRepo, getRepo, listRepos, type Repo } from "./repos.ts";

/** Every slot of the repo is leased and the repo is at its pool size: wait, don't copy. */
export class PoolFull extends PoolError {
  override name = "PoolFull";
}

export type SlotState = "free" | "leased" | "broken";
export type Slot = {
  repo: string;
  idx: number;
  path: string;
  state: SlotState;
  ticket: string | null;
  leased_at: number | null;
  deps_print: string | null;
  broken_why: string | null;
  last_used_at: number | null;
  /** The stream it's set aside for (src/tasks/streams.ts), or null for General's checkouts. */
  stream: string | null;
  /** The process that borrowed it for a moment outside a run (withCheckout, withCommitCheckout); null for a run's. */
  holder_pid: number | null;
  /** A stable number for the slot across the whole machine (its rowid): names its docker project and port block. */
  num: number;
};

export function slotsOf(db: Db, repo?: string): Slot[] {
  return slots.poolSlots(db, repo);
}

export function slotOfTicket(db: Db, ticket: string): Slot | null {
  return slots.poolSlotOfTicket(db, ticket) ?? null;
}

const slotPath = (home: Home, repo: string, idx: number) => join(home.pool, repo, `slot-${idx}`);

/** The environment a worker in `slot` runs with: who it is, where it is, and the docker project and port block that
 * belong to the slot (so containers and volumes are reused per slot, never made per task). */
/** The compose projects of the checkouts that are leased now: the start-up sweep leaves these alone. */
/** The paths of checkouts no one holds: services started from them belong to no one. */
export function freeCheckouts(db: Db): string[] {
  return slots.list(db, { state: "free" }).map((r) => r.path);
}

export function heldComposeProjects(db: Db): Set<string> {
  const rows = slots.poolSlotsNotFree(db);
  return new Set(rows.map((s) => slotEnv(s, "").COMPOSE_PROJECT_NAME as string));
}

export function slotEnv(slot: Slot, ticket: string): Record<string, string> {
  return {
    RADAR_TICKET: ticket,
    RADAR_REPO: slot.repo,
    RADAR_SLOT: `${slot.repo}/slot-${slot.idx}`,
    RADAR_SLOT_PATH: slot.path,
    COMPOSE_PROJECT_NAME: `radar-${slot.repo}-s${slot.idx}`.replace(/[^a-z0-9_-]/g, "-"),
    RADAR_PORT_BASE: String(20000 + slot.num * 20),
  };
}

/** Takes a slot for the ticket's claim and gets it onto the ticket's branch with dependencies current. Throws PoolFull
 * when every slot is busy; any other failure leaves the slot free (or broken, with why) and rethrows. */
/** Which groups of a repo's checkouts a ticket may lease from, in order: its stream's, when it reserves some there,
 *  then General's. The conductor passes its own list (adding a lending stream's). */
export type Groups = (string | null)[];

/** A free checkout in a group other than `group` that has more checkouts than its share, if any (the streams changed
 *  after its slots were made, or a stream was removed). */
function spare(every: Slot[], shares: Map<string | null, number>, group: string | null): Slot | undefined {
  const groups = new Map<string | null, Slot[]>();
  for (const s of every) groups.set(s.stream ?? null, [...(groups.get(s.stream ?? null) ?? []), s]);
  return [...groups.entries()]
    .filter(([g, ss]) => g !== group && ss.length > Math.max(0, shares.get(g) ?? 0))
    .flatMap(([, ss]) => ss.filter((s) => s.state === "free"))
    .sort((a, b) => (b.last_used_at ?? 0) - (a.last_used_at ?? 0))[0];
}

export function lease(c: PoolCtx, ticketId: string, o: { deps?: boolean; groups?: Groups } = {}): Slot {
  const t = mustGet(c.db, ticketId);
  if (t.status !== "in_progress" || !t.claimed_by) throw new PoolError(`${ticketId} isn't claimed`);
  return take(c, ticketId, o);
}

/** A checkout of a ticket's branch for a moment, outside a run: opening or pushing its PR after the run handed it
 *  back. The slot the ticket holds, if it holds one; otherwise a free one borrowed (the warmest), brought onto the
 *  branch with dependencies current, and given back after: anything the moment left (a hook that rewrote a file) is
 *  dropped, never committed. So a repo's hooks run in a checkout of the branch they're about, with its packages. */
export function withCheckout<T>(c: PoolCtx, ticketId: string, fn: (slot: Slot) => T): T {
  const held = slotOfTicket(c.db, ticketId);
  if (held) return fn(held);
  const t = mustGet(c.db, ticketId);
  if (t.status === "in_progress" && t.claimed_by) throw new PoolError(`${ticketId} is running: its run pushes from its own checkout`);
  if (!t.branch || !refExists(getRepo(c.db, t.repo ?? "").path, `refs/heads/${t.branch}`))
    throw new PoolError(`${ticketId}'s branch ${t.branch ?? "(none)"} isn't in the clone`);
  const slot = take(c, ticketId, { holder: process.pid });
  try {
    return fn(slot);
  } finally {
    giveBack(c, ticketId, slot);
  }
}

/** A checkout of `commit` (detached) for a moment, outside any ticket: a free one of the repo's, warm and with its
 *  dependencies brought up to date, so a push from it runs the repo's pre-push hook with the repo's own tools. Given
 *  back clean. Throws when every checkout is busy (a trunk push waits for one rather than make another). */
export function withCommitCheckout<T>(c: PoolCtx, repoName: string, commit: string, fn: (slot: Slot) => T): T {
  const repo = getRepo(c.db, repoName);
  // A repo with no checkouts yet has no installed tools anywhere: a throwaway worktree of the commit is as good.
  if (!slotsOf(c.db, repo.name).length) {
    const dir = join(c.home.pool, `.push-${nowMs()}`);
    gitMust(repo.path, ["worktree", "add", "--quiet", "--detach", dir, commit]);
    try {
      return fn({
        repo: repo.name,
        idx: 0,
        path: dir,
        state: "leased",
        ticket: null,
        leased_at: nowMs(),
        deps_print: null,
        broken_why: null,
        last_used_at: null,
        stream: null,
        holder_pid: null,
        num: 0,
      } as Slot);
    } finally {
      git(repo.path, ["worktree", "remove", "--force", dir]);
    }
  }
  const slot = tx(c.db, () => {
    const free = slotsOf(c.db, repo.name)
      .filter((x) => x.state === "free")
      .sort((a, b) => (b.last_used_at ?? 0) - (a.last_used_at ?? 0))[0];
    if (!free) throw new PoolFull(`${repo.name}: every checkout is busy; try again when one is free`);
    slots.patch(c.db, { repo: repo.name, idx: free.idx }, { state: "leased", ticket: null, leased_at: nowMs(), holder_pid: process.pid });
    return free;
  });
  const log = c.log.with({ repo: slot.repo, slot: `slot-${slot.idx}` });
  try {
    gitMust(slot.path, ["reset", "--hard", "--quiet"]);
    gitMust(slot.path, ["switch", "--detach", "--quiet", commit]);
    syncDeps(c, log, repo, slot);
    return fn(slot);
  } finally {
    try {
      gitMust(slot.path, ["reset", "--hard", "--quiet"]);
      gitMust(slot.path, ["clean", "-fd", "--quiet"]);
    } catch {}
    slots.patch(
      c.db,
      { repo: slot.repo, idx: slot.idx },
      { state: "free", ticket: null, leased_at: null, last_used_at: nowMs(), holder_pid: null },
    );
  }
}

/** Gives a borrowed checkout back clean: what the moment changed is dropped (it was clean when taken). */
function giveBack(c: PoolCtx, ticketId: string | null, slot: Slot, o: { kind?: string; extra?: Record<string, unknown> } = {}): void {
  const log = c.log.with({ ...(ticketId ? { task: ticketId } : {}), repo: slot.repo, slot: `slot-${slot.idx}` });
  try {
    gitMust(slot.path, ["reset", "--hard", "--quiet"]);
    gitMust(slot.path, ["clean", "-fd", "--quiet"]);
    gitMust(slot.path, ["switch", "--detach", "--quiet"]);
    tx(c.db, () => {
      slots.patch(
        c.db,
        { repo: slot.repo, idx: slot.idx },
        { state: "free", ticket: null, leased_at: null, last_used_at: nowMs(), holder_pid: null },
      );
      event(c.db, c.actor, o.kind ?? "slot_released", ticketId, {
        slot: `${slot.repo}/slot-${slot.idx}`,
        wip: null,
        borrowed: true,
        ...o.extra,
      });
    });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    slots.patch(
      c.db,
      { repo: slot.repo, idx: slot.idx },
      { state: "broken", ticket: null, leased_at: null, broken_why: why, holder_pid: null },
    );
    log.error("pool.slot_broken", `couldn't give a borrowed checkout back cleanly; marked broken: ${why}`);
  }
}

/** How old a borrow from before borrows recorded their process (leased, no ticket, no holder) must be to count as
 *  abandoned: longer than any push's pre-push hook takes. */
export const LEGACY_BORROW_MS = 60 * 60_000;

/** Checkouts borrowed for a moment (a push, opening a PR) whose process died before giving them back: a restart
 *  during a push's pre-push hook skips its `finally`, and the checkout stays leased with nothing in it. */
export function abandonedBorrows(db: Db, repo?: string, now = nowMs()): Slot[] {
  return slotsOf(db, repo).filter(
    (s) =>
      s.state === "leased" &&
      (s.holder_pid !== null ? !pidAlive(s.holder_pid) : s.ticket === null && now - (s.leased_at ?? now) > LEGACY_BORROW_MS),
  );
}

/** Gives back every abandoned borrow (above) as its process would have: clean, nothing committed. The conductor runs
 *  this each tick and `radar doctor --fix` on demand. Returns the checkouts freed. */
export function reclaimBorrowed(c: PoolCtx, repo?: string, now = nowMs()): Slot[] {
  const out: Slot[] = [];
  for (const s of abandonedBorrows(c.db, repo, now)) {
    // Still the same lease? (Its process may have given it back, and another taken it, since the read.)
    const cur = slots.get(c.db, { repo: s.repo, idx: s.idx });
    if (cur?.state !== "leased" || cur.holder_pid !== s.holder_pid || cur.leased_at !== s.leased_at) continue;
    giveBack(c, s.ticket, s, { kind: "slot_reclaimed", extra: { pid: s.holder_pid, leased_at: s.leased_at } });
    c.log.warn(
      "pool.reclaimed",
      `${s.repo}/slot-${s.idx} was borrowed${s.ticket ? ` for ${s.ticket}` : ""} by ${s.holder_pid ? `process ${s.holder_pid}` : "a process"} that's gone; given back`,
    );
    out.push(s);
  }
  return out;
}

/** The slot at a path, if it's one of Radar's checkouts. */
export function slotAt(db: Db, path: string): Slot | null {
  return slots.poolSlotAt(db, path) ?? null;
}

function take(c: PoolCtx, ticketId: string, o: { deps?: boolean; groups?: Groups; holder?: number }): Slot {
  const t = mustGet(c.db, ticketId);
  if (!t.repo) throw new PoolError(`${ticketId} has no repo`);
  if (!t.branch) throw new PoolError(`${ticketId} has no branch`);
  const repo = getRepo(c.db, t.repo);
  const existing = slotOfTicket(c.db, ticketId);
  if (existing) return existing;

  // Preflight: nothing on disk changes unless this passes.
  const space = budgetProblem(c.home.pool, c.budget ?? DEFAULT_BUDGET);
  if (space) throw new PoolError(`not leasing a slot: ${space}`);

  // Pick (or reserve) a slot and record the lease in one transaction. Each group (a stream's checkouts, or General's,
  // null) has its share of the pool (src/tasks/streams.ts); the ticket tries the groups it may use, in order.
  const shares = checkoutShares(c.db, repo.name, repo.pool_size);
  const own = streamOf(c.db, t).stream;
  const groups: Groups = o.groups ?? [...(own && shares.has(own) ? [own] : []), null];
  const slot = tx(c.db, () => {
    const every = slotsOf(c.db, repo.name);
    const now = nowMs();
    const holder_pid = o.holder ?? null;
    let leased = false;
    for (const g of groups) {
      const all = every.filter((s) => (s.stream ?? null) === g);
      const size = shares.get(g) ?? 0;
      // Prefer the free slot used most recently: its install and build caches are warmest.
      const free = all.filter((s) => s.state === "free").sort((a, b) => (b.last_used_at ?? 0) - (a.last_used_at ?? 0))[0];
      const taken = !free && all.length < size && every.length >= repo.pool_size ? spare(every, shares, g) : undefined;
      if (free) {
        slots.patch(c.db, { repo: repo.name, idx: free.idx }, { state: "leased", ticket: ticketId, leased_at: now, holder_pid });
      } else if (taken) {
        // The repo is at its size but another group holds more than its share (the streams changed after its slots
        // were made): take over that group's free checkout, the most recently used.
        slots.patch(
          c.db,
          { repo: repo.name, idx: taken.idx },
          { state: "leased", ticket: ticketId, leased_at: now, stream: g, holder_pid },
        );
      } else if (all.length < size && every.length < repo.pool_size) {
        const used = new Set(every.map((s) => s.idx));
        let idx = 1;
        while (used.has(idx)) idx++;
        slots.insert(c.db, {
          repo: repo.name,
          idx,
          path: slotPath(c.home, repo.name, idx),
          state: "leased",
          ticket: ticketId,
          leased_at: now,
          stream: g,
          holder_pid,
        });
      } else continue;
      leased = true;
      break;
    }
    if (!leased) {
      const mine = every.filter((s) => groups.includes(s.stream ?? null));
      const broken = mine.filter((s) => s.state === "broken").length;
      throw new PoolFull(
        `${repo.name}${own && groups.includes(own) ? ` (stream ${own})` : ""}: all ${mine.length} slots are busy${broken ? ` (${broken} broken: radar doctor)` : ""}; ${ticketId} waits`,
      );
    }
    const s = slotOfTicket(c.db, ticketId) as Slot;
    const group = s.stream ?? null;
    // `lent`: the checkout is another stream's, lent while it had nothing ready (invariant stream-reserve-respected).
    event(c.db, c.actor, "slot_leased", ticketId, {
      slot: `${s.repo}/slot-${s.idx}`,
      group,
      stream: own,
      ...(group !== null && group !== own ? { lent: true } : {}),
    });
    return s;
  });

  const log = c.log.with({ task: ticketId, repo: repo.name, slot: `slot-${slot.idx}` });
  try {
    prepare(c, log, repo, slot, t.branch, t.base ?? repo.base);
    if (o.deps !== false) syncDeps(c, log, repo, slot);
    log.info("pool.lease", `slot ready on ${t.branch}`, { path: slot.path });
    return slotOfTicket(c.db, ticketId) as Slot;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    handBack(c, log, slot, why);
    throw e;
  }
}

/** After a failed prepare: free the slot when it's a clean worktree of the repo, otherwise mark it broken. */
function handBack(c: PoolCtx, log: Logger, slot: Slot, why: string): void {
  const repo = getRepo(c.db, slot.repo);
  let healthy = false;
  try {
    healthy = existsSync(slot.path) && commonDir(slot.path) === commonDir(repo.path) && dirtyPaths(slot.path).length === 0;
  } catch {}
  if (healthy) {
    // Detach so the ticket's branch isn't held by an idle slot.
    git(slot.path, ["switch", "--detach", "--quiet"]);
    slots.patch(c.db, { repo: slot.repo, idx: slot.idx }, { state: "free", ticket: null, leased_at: null });
    log.warn("pool.lease_failed", `slot handed back (free): ${why}`);
  } else if (!existsSync(slot.path)) {
    // Never made it to disk: forget the reservation entirely.
    slots.remove(c.db, { repo: slot.repo, idx: slot.idx });
    log.warn("pool.lease_failed", `slot reservation dropped: ${why}`);
  } else {
    slots.patch(c.db, { repo: slot.repo, idx: slot.idx }, { state: "broken", ticket: null, leased_at: null, broken_why: why });
    log.error("pool.slot_broken", `slot marked broken: ${why}`);
  }
}

/** Where new work on `base` starts: the remote's copy, fetched first; or the local branch when it's ahead (work landed
 *  on it locally) or was never pushed. The hub uses the same choice for a worker on another machine
 *  (src/node/assign.ts). */
export function startRef(repo: Repo, base: string, log: Logger): string {
  // A base that's a local branch never pushed (a ticket stacked on another ticket's unpushed work) has nothing to fetch.
  const localOnly = refExists(repo.path, `refs/heads/${base}`) && !refExists(repo.path, `refs/remotes/${repo.fetch_remote}/${base}`);
  if (repo.fetch && localOnly) log.info("git.base_local", `${base} isn't pushed; starting from the local branch`);
  else if (repo.fetch) {
    // `--end-of-options`: a base named by someone else (a fork PR's branch) can't be read as an option to fetch.
    const f = git(repo.path, ["fetch", "--quiet", "--end-of-options", repo.fetch_remote, base], 300_000);
    if (!f.ok) log.warn("git.fetch_failed", `fetch ${repo.fetch_remote} ${base} failed, using what's local: ${f.stderr.trim()}`);
  }
  const remoteBase = `${repo.fetch_remote}/${base}`;
  // A local branch that has everything its remote copy has, and more, is ahead: work landed on it locally (a trunk
  // that \`radar land\` puts tickets on). New work starts from it, or it would miss what's already landed.
  const ahead =
    refExists(repo.path, `refs/heads/${base}`) &&
    refExists(repo.path, remoteBase) &&
    git(repo.path, ["merge-base", "--is-ancestor", remoteBase, `refs/heads/${base}`]).ok;
  const start = ahead ? base : repo.fetch && refExists(repo.path, remoteBase) ? remoteBase : refExists(repo.path, base) ? base : remoteBase;
  if (!refExists(repo.path, start)) throw new PoolError(`base ${base} doesn't exist in ${repo.name}`);
  return start;
}

function prepare(c: PoolCtx, log: Logger, repo: Repo, slot: Slot, branch: string, base: string): void {
  const t0 = nowMs();
  const start = startRef(repo, base, log);

  if (!existsSync(slot.path)) {
    const mine = slotsOf(c.db, repo.name).length;
    log.info("pool.slot_create", `creating slot ${slot.idx} of ${repo.pool_size} (one-time; reused from now on)`, {
      slots: mine,
    });
    excludeFromIndexing(join(c.home.pool, repo.name));
    gitMust(repo.path, ["worktree", "add", "--quiet", "--detach", slot.path, start], 600_000);
  }
  if (commonDir(slot.path) !== commonDir(repo.path)) throw new PoolError(`${slot.path} exists but isn't a worktree of ${repo.path}`);
  const dirty = dirtyPaths(slot.path);
  if (dirty.length) throw new PoolError(`slot ${slot.idx} has uncommitted changes (${dirty.length}); not touching it`);

  if (refExists(slot.path, `refs/heads/${branch}`)) {
    gitMust(slot.path, ["switch", "--quiet", branch]);
    log.info("git.resume", `resumed existing branch ${branch}`);
    // Someone else may have pushed to it (a PR branch): catch up when that loses nothing local.
    const upstream = `${repo.fetch_remote}/${branch}`;
    if (
      repo.fetch &&
      refExists(slot.path, `refs/remotes/${upstream}`) &&
      git(slot.path, ["merge-base", "--is-ancestor", "HEAD", upstream]).ok &&
      git(slot.path, ["merge", "--quiet", "--ff-only", upstream]).ok
    )
      log.info("git.ff", `fast-forwarded ${branch} to ${upstream}`);
  } else {
    gitMust(slot.path, ["switch", "--quiet", "--no-track", "-c", branch, start]);
    log.info("git.branch", `new branch ${branch} from ${start}`);
  }
  log.debug("pool.prepared", "checkout ready", { ms: nowMs() - t0 });
}

/** Brings the ticket's slot's dependencies up to date (a no-op when its lockfiles haven't changed). Workers run this
 * in their own tab, so the install's output is visible and the conductor never waits on it. */
export function ensureDeps(c: PoolCtx, ticketId: string): void {
  const slot = slotOfTicket(c.db, ticketId);
  if (!slot) return;
  const repo = getRepo(c.db, slot.repo);
  syncDeps(c, c.log.with({ task: ticketId, repo: slot.repo, slot: `slot-${slot.idx}` }), repo, slot);
}

/** How many more tickets the repo can take right now without creating a slot past its pool size; within the groups
 *  given (src/pool/pool.ts Groups) when `groups` is. */
export function capacity(db: Db, repoName: string, groups?: Groups): number {
  const repo = getRepo(db, repoName);
  const slots = slotsOf(db, repoName);
  const busy = slots.filter((s) => s.state !== "free").length;
  if (groups === undefined) return repo.pool_size - busy;
  const shares = checkoutShares(db, repoName, repo.pool_size);
  let n = 0;
  for (const g of new Set(groups)) {
    const mine = slots.filter((s) => (s.stream ?? null) === g);
    const freeMine = mine.filter((s) => s.state === "free").length;
    // Its free checkouts, plus ones it may still create (within its share, and within the repo's), plus free ones
    // lease() may take over from a group holding more than its share (slots made before the streams changed). Without
    // that last part a new reservation in a full pool counted no room, and its tickets never started (2026-11-30, the
    // ui lane).
    const room = Math.max(0, (shares.get(g) ?? 0) - mine.length);
    const create = Math.min(room, Math.max(0, repo.pool_size - slots.length));
    const others = new Map<string | null, Slot[]>();
    for (const x of slots) if ((x.stream ?? null) !== g) others.set(x.stream ?? null, [...(others.get(x.stream ?? null) ?? []), x]);
    const surplus = [...others.entries()].reduce(
      (k, [o, ss]) => k + Math.min(ss.filter((x) => x.state === "free").length, Math.max(0, ss.length - Math.max(0, shares.get(o) ?? 0))),
      0,
    );
    n += freeMine + create + Math.min(room - create, surplus);
  }
  return Math.min(n, repo.pool_size - busy);
}

/** Fingerprint of the lockfiles present at the slot's root: the install runs only when this changes. */
export function depsPrint(dir: string, lockfiles: string[]): string | null {
  const h = createHash("sha256");
  let any = false;
  for (const f of lockfiles) {
    const p = join(dir, f);
    if (!existsSync(p)) continue;
    any = true;
    h.update(f).update("\0").update(readFileSync(p)).update("\0");
  }
  return any ? h.digest("hex").slice(0, 16) : null;
}

function syncDeps(c: PoolCtx, log: Logger, repo: Repo, slot: Slot): void {
  if (!repo.install?.length) return;
  const print = depsPrint(slot.path, repo.lockfiles);
  const current = (slots.get(c.db, { repo: slot.repo, idx: slot.idx }) as slots.SlotRow).deps_print;
  if (print && print === current) {
    log.info("deps.skip", "lockfiles unchanged since this slot's last install: no install");
    return;
  }
  const space = budgetProblem(slot.path, c.budget ?? DEFAULT_BUDGET);
  if (space) throw new PoolError(`not installing: ${space}`);
  const [cmd, ...args] = repo.install;
  withLock(
    c.home.root,
    "install",
    () => {
      log.info("deps.install", `${repo.install?.join(" ")} (lockfiles changed)`, { from: current ?? "none", to: print ?? "none" });
      const r = run(cmd as string, args, {
        cwd: slot.path,
        timeoutMs: 30 * 60_000,
        env: { ...process.env, ...installEnv(c.home, undefined, c.db, slot.path) },
      });
      if (!r.ok) {
        const tail = `${r.stderr}\n${r.stdout}`.trim().split("\n").filter(Boolean).slice(-5).join(" | ");
        const why = isAuthFailure(`${r.stderr}\n${r.stdout}`)
          ? `the package registry refused the credentials (radar now shows which registry and the fix): ${tail}`
          : tail;
        slots.patch(c.db, { repo: slot.repo, idx: slot.idx }, { deps_error: why.slice(0, 2000), deps_error_at: nowMs() });
        event(c.db, c.actor, "deps_failed", slot.ticket, { slot: `${slot.repo}/slot-${slot.idx}`, why: why.slice(0, 600) });
        throw new PoolError(`install failed after ${Math.round(r.ms / 1000)}s: ${why}`);
      }
      log.info("deps.installed", "install done", { ms: r.ms });
    },
    { onWait: () => log.info("deps.wait", "another install is running; waiting (installs are serialized)") },
  );
  slots.patch(c.db, { repo: slot.repo, idx: slot.idx }, { deps_print: print, deps_error: null, deps_error_at: null });
}

/** Gives the ticket's slot back to the pool. Uncommitted work becomes a WIP commit on the ticket's branch; the slot
 * detaches and keeps its files (deps, build caches) for the next ticket. Returns the WIP commit, if one was made. */
export function releaseSlot(c: PoolCtx, ticketId: string): { slot: Slot | null; wip: string | null } {
  const slot = slotOfTicket(c.db, ticketId);
  if (!slot) return { slot: null, wip: null };
  const log = c.log.with({ task: ticketId, repo: slot.repo, slot: `slot-${slot.idx}` });
  let wip: string | null = null;
  try {
    if (!existsSync(slot.path)) throw new PoolError(`${slot.path} is gone`);
    const role = tickets.get(c.db, ticketId)?.role;
    const keeps = !role || loadRoleSafe(c.home, role)?.commits !== false;
    const dirty = dirtyPaths(slot.path);
    if (!keeps) {
      // A role that doesn't change branches (a reviewer) leaves nothing behind: abort whatever it started, drop its
      // changes, and delete the throwaway branch it worked on, so the next lease starts from the PR's real head.
      const throwaway = currentBranch(slot.path);
      for (const abort of [
        ["merge", "--abort"],
        ["rebase", "--abort"],
        ["cherry-pick", "--abort"],
      ])
        git(slot.path, abort);
      gitMust(slot.path, ["reset", "--hard", "--quiet"]);
      gitMust(slot.path, ["clean", "-fd", "--quiet"]);
      gitMust(slot.path, ["switch", "--detach", "--quiet"]);
      if (throwaway?.includes("review-")) git(slot.path, ["branch", "-D", throwaway]);
      if (dirty.length) log.info("git.discard", `discarded ${dirty.length} change(s) a ${role} left (it doesn't keep work)`);
    } else if (dirty.length) {
      const branch = currentBranch(slot.path);
      if (!branch) throw new PoolError(`slot ${slot.idx} has ${dirty.length} uncommitted changes on a detached HEAD`);
      gitMust(slot.path, ["add", "--all"]);
      gitMust(slot.path, [
        "-c",
        "user.name=radar",
        "-c",
        "user.email=radar@localhost",
        "commit",
        "--quiet",
        "--no-verify",
        "-m",
        "wip: uncommitted work saved by radar on release",
        "-m",
        "Radar-WIP: true",
      ]);
      wip = gitMust(slot.path, ["rev-parse", "--short", "HEAD"]);
      log.info("git.wip", `saved ${dirty.length} uncommitted change(s) as ${wip} on ${branch}`);
    }
    gitMust(slot.path, ["switch", "--detach", "--quiet"]);
    // The checkout's services go down with it (its down step); a failure is the sweep's, never the release's.
    const steps = getRepo(c.db, slot.repo).steps;
    if (steps.down) teardown(steps, slot.path, stepEnv(slot.path, slotEnv(slot, ticketId)), log);
    // And whatever else the run started from this checkout, under any name.
    stopStacksIn(slot.path, log);
    tx(c.db, () => {
      slots.patch(c.db, { repo: slot.repo, idx: slot.idx }, { state: "free", ticket: null, leased_at: null, last_used_at: nowMs() });
      event(c.db, c.actor, "slot_released", ticketId, { slot: `${slot.repo}/slot-${slot.idx}`, wip });
    });
    log.info("pool.release", `slot free${wip ? ` (work saved as ${wip})` : ""}`);
    // Docker's disk, now the stack is down: over budget, a detached prune brings it back (src/pool/docker.ts).
    dockerBudgetSoon(c);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    slots.patch(c.db, { repo: slot.repo, idx: slot.idx }, { state: "broken", ticket: null, leased_at: null, broken_why: why });
    log.error("pool.slot_broken", `couldn't release cleanly, slot left as it is and marked broken: ${why}`);
  }
  return { slot, wip };
}

/** Where `repairSlot(…, { save: true })` keeps what a broken slot held: a commit off its HEAD, on no branch. */
export const slotSalvageRef = (repo: string, idx: number, at: number) => `refs/radar/salvage/slot-${repo}-${idx}/${at}`;

/** Marks a broken slot free again once it's a clean worktree of its repo. With `save`, a slot left with uncommitted
 * changes is made clean first, without losing them: everything in it (new files too, ignored ones aside) is committed
 * off its HEAD to a salvage ref, moving no branch, and only then is the checkout reset. Returns the ref, if one was made. */
export function repairSlot(c: PoolCtx, repo: string, idx: number, o: { save?: boolean } = {}): Slot & { saved?: string } {
  const s = slotsOf(c.db, repo).find((x) => x.idx === idx);
  if (!s) throw new PoolError(`no slot ${repo}/slot-${idx}`);
  if (s.state !== "broken") return s;
  const r = getRepo(c.db, repo);
  if (!existsSync(s.path)) {
    slots.remove(c.db, { repo, idx });
    git(r.path, ["worktree", "prune"]);
    c.log.info("pool.repair", `slot-${idx} directory was gone; forgot it (it's recreated on demand)`, { repo });
    return s;
  }
  if (commonDir(s.path) !== commonDir(r.path)) throw new PoolError(`${s.path} isn't a worktree of ${r.path}`);
  const dirty = dirtyPaths(s.path);
  let saved: string | undefined;
  if (dirty.length && !o.save)
    throw new PoolError(
      `slot-${idx} has ${dirty.length} uncommitted change(s): \`radar pool repair ${repo} ${idx} --save\` keeps them on a salvage ref and frees the slot`,
    );
  if (dirty.length) {
    // A merge, rebase or cherry-pick left half done would block the reset; its state is in the files we save.
    for (const abort of [
      ["merge", "--abort"],
      ["rebase", "--abort"],
      ["cherry-pick", "--abort"],
    ])
      git(s.path, abort);
    // A throwaway index, so the checkout's own (and any branch) is untouched until the work is safe on its ref.
    const index = join(gitMust(s.path, ["rev-parse", "--absolute-git-dir"]), "radar-salvage-index");
    const env = { GIT_INDEX_FILE: index };
    try {
      gitMust(s.path, ["read-tree", "HEAD"], undefined, env);
      gitMust(s.path, ["add", "--all"], undefined, env);
      const tree = gitMust(s.path, ["write-tree"], undefined, env);
      const sha = gitMust(s.path, [
        "-c",
        "user.name=radar",
        "-c",
        "user.email=radar@localhost",
        "commit-tree",
        tree,
        "-p",
        "HEAD",
        "-m",
        `wip: what ${repo}/slot-${idx} held when it was repaired (${dirty.length} change(s))`,
        "-m",
        "Radar-WIP: true",
      ]);
      saved = slotSalvageRef(repo, idx, nowMs());
      gitMust(s.path, ["update-ref", saved, sha]);
    } finally {
      rmSync(index, { force: true });
    }
    gitMust(s.path, ["reset", "--hard", "--quiet"]);
    gitMust(s.path, ["clean", "-fd", "--quiet"]);
    event(c.db, c.actor, "slot_salvaged", null, { slot: `${repo}/slot-${idx}`, ref: saved, changes: dirty.length });
    c.log.info("pool.salvage", `slot-${idx}'s ${dirty.length} uncommitted change(s) saved to ${saved}`, { repo });
  }
  git(s.path, ["switch", "--detach", "--quiet"]);
  slots.patch(c.db, { repo, idx }, { state: "free", broken_why: null });
  c.log.info("pool.repair", `slot-${idx} is clean: free again`, { repo });
  return { ...(slotsOf(c.db, repo).find((x) => x.idx === idx) as Slot), ...(saved ? { saved } : {}) };
}

/** Shrinks the repo's pool to `size`: free slots above it are renamed into trash (instant) and unregistered. Returns
 * the trash paths; the caller deletes them (`emptyTrash`), in the foreground, throttled. */
export function shrink(c: PoolCtx, repo: string, size: number): string[] {
  if (!Number.isInteger(size) || size < 0) throw new PoolError("size is a whole number");
  const r = getRepo(c.db, repo);
  const extra = slotsOf(c.db, repo).filter((s) => s.idx > size);
  const busy = extra.filter((s) => s.state === "leased");
  if (busy.length) throw new PoolError(`slots ${busy.map((s) => s.idx).join(", ")} are leased; release them first`);
  const trashed: string[] = [];
  for (const s of extra) {
    if (existsSync(s.path)) {
      const dest = join(c.home.trash, `${repo}-slot-${s.idx}-${nowMs()}`);
      renameSync(s.path, dest);
      trashed.push(dest);
    }
    slots.remove(c.db, { repo, idx: s.idx });
    c.log.info("pool.shrink", `slot-${s.idx} moved to trash`, { repo });
  }
  git(r.path, ["worktree", "prune"]);
  repos.patch(c.db, repo, { pool_size: Math.max(1, size) });
  return trashed;
}

/** Removes one free (or broken) slot: its directory goes to trash and git forgets the worktree. The pool size is
 * unchanged, so the slot is made again on demand. Returns the trash path (null when the directory was already gone). */
export function deleteSlot(c: PoolCtx, repo: string, idx: number): string | null {
  const s = slotsOf(c.db, repo).find((x) => x.idx === idx);
  if (!s) throw new PoolError(`no slot ${repo}/slot-${idx}`);
  if (s.state === "leased") throw new PoolError(`${repo}/slot-${idx} is leased to ${s.ticket}; release it first`);
  if (s.state === "broken" && existsSync(s.path) && dirtyPaths(s.path).length)
    throw new PoolError(`${repo}/slot-${idx} has uncommitted changes; commit or discard them in ${s.path} first`);
  let dest: string | null = null;
  if (existsSync(s.path)) {
    dest = join(c.home.trash, `${repo}-slot-${idx}-${nowMs()}`);
    renameSync(s.path, dest);
  }
  tx(c.db, () => {
    slots.remove(c.db, { repo, idx });
    event(c.db, c.actor, "slot_deleted", null, { slot: `${repo}/slot-${idx}`, trash: dest });
  });
  git(getRepo(c.db, repo).path, ["worktree", "prune"]);
  c.log.info("pool.slot_delete", `slot-${idx} moved to trash`, { repo });
  return dest;
}

export type RepoHealth = {
  repo: string;
  poolSize: number;
  slots: { free: number; leased: number; broken: number };
  /** Worktrees git knows about that aren't Radar slots (made by hand or by other tools). */
  foreign: string[];
  /** Registered worktrees whose directory is gone (`git worktree prune` clears them; metadata only). */
  prunable: string[];
  /** Slots in the database whose directory is missing. */
  missing: number[];
  /** Leases whose ticket isn't in progress any more (a borrow for one, by a live process, is in use: not these). */
  orphaned: number[];
  /** Checkouts borrowed by a process that died before giving them back (abandonedBorrows). */
  abandoned: number[];
};

/** Compares the database with what's on disk and in git. Reads only; `radar doctor --fix` acts on it. */
export function health(c: PoolCtx, repo: Repo): RepoHealth {
  const slots = slotsOf(c.db, repo.name);
  const known = new Set(slots.map((s) => s.path));
  const wts = worktrees(repo.path).slice(1);
  const abandoned = abandonedBorrows(c.db, repo.name).map((s) => s.idx);
  const orphaned = slots
    .filter((s) => s.state === "leased" && s.ticket && s.holder_pid === null)
    .filter((s) => tickets.get(c.db, s.ticket as string)?.status !== "in_progress")
    .map((s) => s.idx);
  return {
    repo: repo.name,
    poolSize: repo.pool_size,
    slots: {
      free: slots.filter((s) => s.state === "free").length,
      leased: slots.filter((s) => s.state === "leased").length,
      broken: slots.filter((s) => s.state === "broken").length,
    },
    foreign: wts.filter((w) => !w.prunable && !known.has(w.path)).map((w) => w.path),
    prunable: wts.filter((w) => w.prunable).map((w) => w.path),
    missing: slots.filter((s) => !existsSync(s.path)).map((s) => s.idx),
    orphaned,
    abandoned,
  };
}

// Changing or forgetting a repo changes its pool: a smaller pool_size trashes free slots above it, and a repo removed
// trashes them all (shrink, above).
const COLUMNS: (keyof RepoPatch)[] = [
  "path",
  "pool_size",
  "base",
  "install",
  "lockfiles",
  "steps",
  "trunk_push",
  "fetch",
  "fetch_remote",
  "push_remote",
  "push_on",
  "branch_prefix",
  "risk",
  "land",
  "land_by",
];

/** Changes the repo's fields in `patch`; returns the repo and any slots it moved to trash. */
export function updateRepo(c: PoolCtx, name: string, patch: RepoPatch): { repo: Repo; trashed: string[] } {
  const old = getRepo(c.db, name);
  for (const k of Object.keys(patch)) if (!COLUMNS.includes(k as keyof RepoPatch)) throw new PoolError(`can't change repo field ${k}`);
  const next: Repo = { ...old, ...patch, ...(patch.path ? { path: toplevel(patch.path) } : {}) };
  if (next.path !== old.path && slotsOf(c.db, name).length)
    throw new PoolError(
      `${name} has slots made from ${old.path}; remove them first (radar patch repo ${name} --pool_size … or radar delete slot …)`,
    );
  validateRepo(next);
  // A smaller pool must still leave General a checkout after what the streams reserve in it.
  if (next.pool_size < old.pool_size) {
    try {
      const pools = new Map(listRepos(c.db).map((r) => [r.name, r.pool_size]));
      pools.set(name, next.pool_size);
      checkStreams(c.db, listStreams(c.db), Number.MAX_SAFE_INTEGER, pools);
    } catch (e) {
      throw new PoolError((e as Error).message);
    }
  }
  const changed = COLUMNS.filter((k) => JSON.stringify(old[k]) !== JSON.stringify(next[k]));
  if (!changed.length) return { repo: old, trashed: [] };
  // Lowering the pool size: free slots above it go to trash; a leased one refuses the whole patch.
  const trashed = next.pool_size < old.pool_size ? shrink(c, name, next.pool_size) : [];
  tx(c.db, () => {
    // JSON columns (install, lockfiles, steps) are serialised by the adapter.
    const set = Object.fromEntries(changed.map((k) => [k, k === "fetch" ? (next[k] ? 1 : 0) : next[k]])) as repos.RepoPatch;
    repos.patch(c.db, name, { ...set, updated_at: nowMs() });
    event(c.db, c.actor, "repo_updated", null, {
      repo: name,
      changes: Object.fromEntries(changed.map((k) => [k, [old[k], next[k]]])),
    });
  });
  c.log.info("repo.update", `${name}: ${changed.map((k) => `${k} ${JSON.stringify(old[k])} -> ${JSON.stringify(next[k])}`).join(", ")}`, {
    repo: name,
  });
  return { repo: getRepo(c.db, name), trashed };
}

/** Forgets the repo: its slots go to trash and git's worktree entries for them are pruned. Your clone and every
 * branch in it are untouched. Refused while a slot is leased or an open ticket names the repo. */
export function removeRepo(c: PoolCtx, name: string): { trashed: string[] } {
  const repo = getRepo(c.db, name);
  const open = openTicketIdsInRepo(c.db, name);
  if (open.length) throw new PoolError(`${name} has open tickets (${open.map((t) => t.id).join(", ")}); finish, cancel or move them first`);
  const trashed = shrink(c, name, 0);
  tx(c.db, () => {
    repos.remove(c.db, name);
    event(c.db, c.actor, "repo_deleted", null, { repo: name, path: repo.path });
  });
  c.log.info("repo.delete", `removed ${name}; ${trashed.length} slot(s) in trash, clone untouched`, { repo: name });
  return { trashed };
}
