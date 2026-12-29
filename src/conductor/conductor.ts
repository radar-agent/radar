// The conductor: a foreground loop (it runs in its own Herdr tab, never as a daemon) that turns ready tickets into
// running workers, within hard limits, and tidies up after them. Each tick:
//   1. reap   - claims whose lease expired (the worker died) are released: work saved as a WIP commit, slot freed,
//               the ticket retried later with backoff, or parked after maxAttempts. Checkouts borrowed for a push by a
//               process that died mid-way are given back.
//   2. tidy   - the panes Radar recorded whose owner (a run, a job) ended are closed once their grace has passed
//               (src/herdr/panes.ts): tabGraceMs after a clean hand-back, failedTabGraceMs after a failure.
//   3. start  - ready tickets are claimed, given a slot (only if their repo has room: no claim churn when full) and
//               launched in a new tab running `radar work`.
// Nothing here waits on an install or an agent: workers do that in their own tabs.

import { clearHeartbeat, writeHeartbeat } from "../context/situation.ts";
import { type Actor, type Db, event, tx } from "../data/db.ts";
import { budgetReachedNoted, inProgressClaims, runningAway, runsOnAccount } from "../data/queries/conductor.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import * as tickets from "../data/tables/tickets.ts";
import * as workers from "../data/tables/workers.ts";
import type { Forge } from "../forge/forge.ts";
import { budgetHold, budgetsOf } from "../harness/catalog.ts";
import { isAgentDown, isLoggedOut, isUsageLimit, resetTime } from "../harness/down.ts";
import {
  agentsFailing,
  CRASH_RUN,
  HOLD_MS,
  type Hold,
  heldNow,
  holdContinues,
  LIMIT_HOLD_MAX_MS,
  LIMIT_HOLD_MS,
  LIMIT_PROBE_MS,
  LOGIN_HOLD_MAX_MS,
  liftHold,
  probeState,
  probing,
  QUICK_CRASH_MS,
  type Scope,
  scopeText,
} from "../harness/holds.ts";
import { routeForWork } from "../harness/pick.ts";
import type { Fetch } from "../harness/priors.ts";
import { adapter, harnessLabel, installed as harnessOnPath } from "../harness/registry.ts";
import { accountOf, type Route, type RouteAdvised, type RouteChoice, routeText, SCRIPT_ROUTE } from "../harness/routes.ts";
import { CLEAN_OUTCOMES, isGone, type PaneOwner, type SweepReport } from "../herdr/panes.ts";
import { escalateStale, requeueAnswered } from "../inbox/asks.ts";
import { openingsAwaitingCheckout, retryPrOpenings } from "../inbox/inbox.ts";
import { remindLead } from "../lead/pending.ts";
import { type Config, followConfig, type HarnessName } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { redact } from "../lib/redact.ts";
import { sweepRunProcesses } from "../lib/run-processes.ts";
import { local, nowMs } from "../lib/time.ts";
import { unhealthy } from "../machines/health.ts";
import {
  LOCAL,
  listMachines,
  nodeCanRun,
  noteMachineChanges,
  noWork,
  placementRuledOut,
  placeTicket,
  runningOn,
  workerCaps,
} from "../machines/machines.ts";
import { sampleHubSoon } from "../machines/vitals.ts";
import { assign, withdrawUnpicked } from "../node/assign.ts";
import { dockerBudgetSoon, dockerRoom } from "../pool/docker.ts";
import { sweepLeftovers } from "../pool/leftovers.ts";
import {
  capacity,
  freeCheckouts,
  type Groups,
  heldComposeProjects,
  lastRunStillIn,
  lease,
  PoolFull,
  reclaimBorrowed,
  releaseSlot,
  releaseStuck,
  SlotBroken,
  slotEnv,
  slotOfTicket,
} from "../pool/pool.ts";
import { findRepo } from "../pool/repos.ts";
import { sweepCompose } from "../pool/steps.ts";
import { prFollowThrough, prGoneBeforeStart } from "../prs/closeout.ts";
import { loadRole } from "../roles/roles.ts";
import { startBlock } from "../tasks/autonomy.ts";
import { driveTick } from "../tasks/drive.ts";
import { endWorker, handOnUnansweredStops } from "../tasks/finish.ts";
import { LOOP_RUNNERS } from "../tasks/loop.ts";
import { chooseRole, type RoleChoice } from "../tasks/stage-roles.ts";
import { listStreams, StreamRoom } from "../tasks/streams.ts";
import { claim, readyTickets, release, staleClaims, type Ticket, waitsForWorker } from "../tasks/tickets.ts";
import { foldLead } from "../usage/lead.ts";
import { clockTick } from "./clock.ts";
import { jobsEnded, runJobs, startJob } from "./jobs.ts";
import { askLogin, settlePersonAsks } from "./person-asks.ts";
import { prepareFirst } from "./small.ts";
import { retryWaitingReviews } from "./steps.ts";

/** label: a short id (the ticket); title: what it's doing, shown on its pane; group: share a tab with others of the
 * group ("workers"), each in a pane, instead of a tab of its own; owner: what must end before the pane may close. */
export type LaunchSpec = {
  label: string;
  cwd: string;
  env: Record<string, string>;
  command: string;
  owner: PaneOwner;
  title?: string;
  group?: string;
};
export type Launched = { tabId: string | null; paneId: string | null };
export type SweepOpts = { now: number; tabGraceMs: number; failedTabGraceMs: number; log?: Logger };

/** Where workers run. Production: Herdr panes (src/herdr/launcher.ts). Tests: a fake. */
export interface Launcher {
  /** Opens a pane and runs the command in it; the production launcher records the pane first (src/herdr/panes.ts). */
  start(spec: LaunchSpec): Promise<Launched>;
  /** Closes what `start` opened: the worker's pane (or its tab, when it had one of its own). For runs whose pane
   *  isn't recorded. */
  close(w: Launched): Promise<void>;
  /** Closes the recorded panes whose owner ended past its grace. A launcher that records none has none. */
  sweep?(o: SweepOpts): Promise<SweepReport>;
}

export type ConductorCtx = {
  db: Db;
  home: Home;
  cfg: Config;
  log: Logger;
  launcher: Launcher;
  /** Builds the shell command a worker tab runs for a claim. */
  workCommand: (ticket: string, epoch: number) => string;
  actor?: Actor;
  /** The shell command for a scheduled job. */
  jobCommand?: (job: string) => string;
  /** Environment every worker tab gets (RADAR_HOME, PATH with the radar shim). */
  baseEnv?: Record<string, string>;
  /** Whether a harness's CLI is installed (tests pass their own); routes whose harness isn't are skipped. */
  available?: (h: HarnessName) => boolean;
  /** Tells the lead about news that needs its judgement (src/lead/wake.ts). */
  waker?: { tick(): Promise<unknown> };
  /** Follows pull requests and files their rounds (src/prs/follow.ts). */
  prWatcher?: { tick(): Promise<unknown> };
  /** The git hosts: asked whether a PR is still open before work tied to it starts (src/prs/closeout.ts). */
  gh?: Forge;
  /** Checks, in the background, whether a connection (or one model of it) held for a usage limit still is
   *  (src/conductor/limit-check.ts); the real conductor passes it, tests their own or none. */
  limitCheck?: (account: string, model?: string) => void;
  /** How jobs reach the public internet (a module's daily read of public model data); the real conductor passes the
   *  global fetch, tests their own or none, and a job given none skips what needs it. */
  fetch?: Fetch;
};

const JOB_TITLES: Record<string, string> = { sleep: "Sleep pass: learning from your edits" };

/** What a worker's pane is called: what it's doing first (that's what you scan for), its ticket id last. */
export function paneTitle(t: { id: string; title: string }, max = 52): string {
  const title = t.title.replace(/\s+/g, " ").trim();
  return `${title.length > max ? `${title.slice(0, max - 1)}…` : title} · ${t.id}`;
}

export type TickReport = { reaped: string[]; closedTabs: number; started: string[]; waiting: string[]; failed: string[] };

// Holds (a usage limit, a lost login, a run of quick deaths) are read from the agent exits: src/harness/holds.ts. A usage
// limit or a lost login, in the providers' words and each harness's own (its adapter's `down`): src/harness/down.ts.
export {
  agentsFailing,
  CRASH_RUN,
  HOLD_MS,
  isAgentDown,
  isLoggedOut,
  isUsageLimit,
  LIMIT_HOLD_MS,
  LIMIT_PROBE_MS,
  probing,
  QUICK_CRASH_MS,
  resetTime,
};

const heldNoted = new Map<string, number>();
const routeNoted = new Map<string, string>();
const capNoted = new Set<string>();

/** Moves the development loop's runners: what a workflow runs in place of the code (the flows module). */
function loopPass(c: ConductorCtx): void {
  for (const r of LOOP_RUNNERS.list())
    try {
      r.pass?.(c);
    } catch (e) {
      c.log.warn("loop_runner_failed", `${r.id}: ${(e as Error).message}`);
    }
}

export async function tick(c: ConductorCtx, now = nowMs()): Promise<TickReport> {
  const actor = c.actor ?? "conductor";
  const pc = { db: c.db, home: c.home, log: c.log, actor, budget: c.cfg.budget };
  const policy = { maxAttempts: c.cfg.maxAttempts, retryBaseMs: c.cfg.retryBaseMs };
  const report: TickReport = { reaped: [], closedTabs: 0, started: [], waiting: [], failed: [] };
  // Worker machines that went offline or came back: the lead hears.
  noteMachineChanges(c.db, now);
  // Work handed to a machine that stopped taking work before picking it up goes back to the queue.
  const byName = new Map(listMachines(c.db).map((m) => [m.name, m]));
  withdrawUnpicked(
    c.db,
    actor,
    (name) => {
      const m = byName.get(name);
      return m ? noWork(m) : `${name} is gone`;
    },
    policy,
    now,
  );
  // Work that waited in review for a reviewer goes back through review once one can run.
  try {
    retryWaitingReviews(c);
  } catch (e) {
    c.log.warn("review_retry_failed", (e as Error).message);
  }
  // The development loop's runners (a workflow per ticket, the flows module) move first, so what they queue starts now.
  loopPass(c);
  // Docker's disk, checked while runs fill it, not only when one ends (detached; once in ten minutes: src/pool/docker.ts).
  dockerBudgetSoon(pc, now);
  // What runs that ended left running here (src/lib/run-processes.ts): once in five minutes, in the background.
  leftoverProcessesSoon(c, now);
  // This machine's vitals for the Machines page (worker machines send theirs with each poll): once in 20 s, in place.
  sampleHubSoon(c.db, c.home.root, c.cfg.budget, now);

  // 0. Scheduled jobs (the sleep pass): due ones open in a tab of their own, like any worker.
  for (const s of c.cfg.schedule) {
    const lastAt = jobRuns.lastAt(c.db, s.job);
    if (lastAt && now - lastAt < s.everyHours * 3_600_000) continue;
    jobRuns.insert(c.db, { job: s.job, at: now, status: "started", note: "scheduled" });
    try {
      // A job's pane closes itself when the job succeeds (`&& exit`); a failed one stays open to be read.
      await c.launcher.start({
        label: s.job,
        title: JOB_TITLES[s.job] ?? s.job,
        group: "workers",
        cwd: c.home.root,
        env: { ...c.baseEnv, RADAR_HOME: c.home.root },
        command: `${c.jobCommand?.(s.job) ?? `radar ${s.job}`} && exit`,
        owner: { kind: "job", job: s.job },
      });
      c.log.info("conductor.job", `started the scheduled ${s.job} job`);
    } catch (e) {
      c.log.error("conductor.job_failed", `couldn't start ${s.job}: ${(e as Error).message}`);
    }
  }

  // 0b. The clock: commitments coming due, notes to review, announced once each.
  clockTick(c.db, now);
  // 0b'. Tickets whose worker stopped to ask, and every ask is answered: back on the queue. Answering does it at once;
  // this catches any the answer didn't (one answered from another process mid-change, or marked by a migration).
  // Workers' asks the lead hasn't handled in time go on to the person (src/inbox/asks.ts): a busy lead never holds work up.
  for (const id of escalateStale(c.db, c.cfg.askLeadMs, now))
    c.log.info("conductor.ask_escalated", `${id}: the lead didn't answer in time; it's in the person's inbox`);
  for (const id of requeueAnswered(c.db, actor))
    c.log.info("conductor.answers_in", `${id}: every ask is answered; back on the queue`, { task: id });
  // PRs that failed to open only because every checkout was busy: opened again now that one may be free.
  for (const id of retryPrOpenings({ db: c.db, home: c.home, actor }, now))
    c.log.info("conductor.pr_retry", `${id}: opening its PR again (the pool was full last time)`, { task: id });
  // Decisions the lead has left waiting (asks, proposals, work assigned to it): a reminder, so a missed news line
  // doesn't leave them for days (src/lead/pending.ts).
  const reminded = remindLead(c.db, now);
  if (reminded.length)
    c.log.info("conductor.lead_pending", `reminded the lead of ${reminded.length} decision(s) waiting: ${reminded.join(", ")}`);

  // 1a. Stops someone asked of a running worker that it never answered (it's gone, or hung): hand those tickets on
  // where they were asked to go now, rather than when the lease runs out and as a failed attempt.
  for (const id of handOnUnansweredStops(c, now)) report.reaped.push(id);

  // 1. Reap expired leases.
  for (const t of staleClaims(c.db, now)) {
    const log = c.log.with({ task: t.id });
    const { wip } = releaseSlot(pc, t.id);
    const after = release(
      c.db,
      actor,
      t.id,
      t.claim_epoch,
      { to: "todo", error: "lease expired: the worker stopped sending heartbeats" },
      policy,
      now,
    );
    endWorker(c.db, t.id, t.claim_epoch, "lease_expired", now);
    log.warn(
      "conductor.reap",
      `lease expired; ${after.status === "backlog" ? "parked for a human" : "will retry"}${wip ? `, work saved as ${wip}` : ""}`,
      {
        attempts: after.attempts,
      },
    );
    report.reaped.push(t.id);
  }
  // 1b. Checkouts borrowed for a push or a PR whose process died mid-way (a restart during a pre-push hook): its
  // `finally` never ran, so give them back here, or the pool is a checkout short for good.
  reclaimBorrowed(pc, undefined, now);
  // 1c. Checkouts still leased to a ticket nothing runs any more: its run stopped to ask and its agent has gone
  // without the release at its exit (its pane closed first, or the process died).
  releaseStuck(pc, undefined, now);
  // The person's asks for a lost login or a machine that can't set up, whose problem went away without an answer.
  settlePersonAsks(c.db);

  // 2. Close the panes whose owner finished: soon after a clean hand-back (its handoff has the story), later after a
  // failure (so the person can read what went wrong). Only panes Radar recorded, each checked against Herdr first,
  // and marked closed only once Herdr confirms (src/herdr/panes.ts).
  try {
    const swept = await c.launcher.sweep?.({ now, tabGraceMs: c.cfg.tabGraceMs, failedTabGraceMs: c.cfg.failedTabGraceMs, log: c.log });
    if (swept) report.closedTabs += swept.closed;
  } catch (e) {
    c.log.warn("conductor.sweep_failed", (e as Error).message);
  }
  // Runs without a recorded pane: their row's pane, marked closed once the close went through or it's gone.
  const done = workers.endedWithOpenTabs(c.db, now - c.cfg.tabGraceMs, now - c.cfg.failedTabGraceMs, CLEAN_OUTCOMES);
  for (const w of done) {
    try {
      await c.launcher.close({ tabId: w.tab_id, paneId: w.pane_id });
    } catch (e) {
      if (!isGone(e)) {
        c.log.debug("conductor.tab_close", `couldn't close ${w.pane_id ?? w.tab_id}; trying again: ${(e as Error).message}`, {
          task: w.ticket,
        });
        continue;
      }
    }
    workers.patch(c.db, { ticket: w.ticket, epoch: w.epoch }, { tab_closed: 1 });
    report.closedTabs++;
  }

  // 3. Start ready tickets, within the global cap and each repo's pool, unless the agent itself is failing.
  const running = inProgressClaims(c.db).length;
  // Each connection is held on its own, and a model on it alone for a limit that is the model's own: a hold moves work
  // to the next configuration a role has, instead of stopping everything (src/harness/holds.ts).
  const holds = new Map<string, Hold | null>();
  const holdOf = (scope: Scope) => {
    const key = scopeText(scope);
    if (!holds.has(key)) {
      const held = agentsFailing(c.db, now, scope.account, scope.model);
      holds.set(key, held);
      if (held && heldNoted.get(key) !== held.since) {
        heldNoted.set(key, held.since);
        c.log.warn("conductor.held", heldMessage(key, held));
        event(c.db, "conductor", "workers_held", null, {
          account: scope.account,
          ...(held.model ? { model: held.model } : {}),
          until: held.until,
          ...(held.resets ? { resets: held.resets } : {}),
          why: held.why,
          kind: held.kind,
          ...(holdContinues(c.db, scope, held.kind, now) ? { continues: true } : {}),
        });
        // Only the person logs in: asked once, in their inbox, however many probes find it still logged out.
        if (held.kind === "login") askLogin(c.db, scope.account, held.why, held.until);
      }
      // Held for a usage limit: check whether it's still there, rather than assume it until the reset.
      if (held?.kind === "limit") c.limitCheck?.(scope.account, held.model);
    }
    return holds.get(key) ?? null;
  };
  // After a hold (or a quick death) on a connection or a model, one worker on it goes first, and the rest wait until it
  // has lasted past the quick-crash window. A run that started before the hold is no probe.
  const probes = new Map<string, "first" | "waiting" | null>();
  const probeOf = (scope: Scope) => {
    const key = scopeText(scope);
    if (!probes.has(key)) probes.set(key, probeState(c.db, now, scope));
    return probes.get(key) ?? null;
  };
  const scopesOf = (r: Route, account: string): Scope[] => [{ account }, ...(r.model ? [{ account, model: r.model }] : [])];
  const blocked = (account: string, r: Route): string | null => {
    const cap = budgetHold(c.db, c.cfg, account, now);
    if (cap) return `${account} is over a spending cap until ${local(cap.until)} (${cap.why})`;
    for (const scope of scopesOf(r, account)) {
      const held = holdOf(scope);
      if (held)
        return `${scopeText(scope)} is held until ${local(held.until)} (${held.kind === "limit" ? "a usage limit" : held.kind === "login" ? "not logged in" : "agents dying at start"})`;
    }
    for (const scope of scopesOf(r, account))
      if (probeOf(scope) === "waiting") return `${scopeText(scope)} is being tried with one worker first`;
    return null;
  };
  /** A run starting on `r`: a scope where it's the probe has its one. */
  const started = (r: Route, account: string) => {
    for (const scope of scopesOf(r, account)) if (probeOf(scope) === "first") probes.set(scopeText(scope), "waiting");
  };
  // Spending caps set to warn: the lead hears once per window when one is reached (one set to hold holds, above).
  for (const account of Object.keys(c.cfg.catalog?.connections ?? {}))
    for (const b of budgetsOf(c.db, c.cfg, account, now).filter((x) => x.over)) {
      const key = `${account}|${b.window}|${b.resets}`;
      if (capNoted.has(key) || budgetReachedNoted(c.db, key)) {
        capNoted.add(key);
        continue;
      }
      capNoted.add(key);
      c.log.warn(
        "budget.reached",
        `${account} has spent $${b.spent.toFixed(2)} of its $${b.usd} ${b.window} cap${b.action === "hold" ? ": held until it resets" : " (a warning; it keeps running)"}`,
      );
      event(c.db, "conductor", "budget_reached", null, {
        key,
        account,
        window: b.window,
        usd: b.usd,
        spent: b.spent,
        action: b.action,
        resets: b.resets,
      });
    }
  // Where each ticket runs (src/machines/machines.ts): an enabled machine with room and the labels it needs. Each
  // machine has its own workers: this one maxWorkers (or its own lower cap), each worker machine its own max_workers on
  // top (workerCaps); a machine that gets no work has none.
  const machines = listMachines(c.db);
  const onMachine = runningOn(c.db);
  const nodes = machines.filter((m) => m.kind === "node");
  const away = new Set(runningAway(c.db));
  const caps = workerCaps(machines, c.cfg.maxWorkers);
  let hubFree = caps.filter((x) => x.local).reduce((n, x) => n + x.cap, 0) - (running - away.size);
  let room = Math.max(0, hubFree) + caps.filter((x) => !x.local).reduce((n, x) => n + Math.max(0, x.cap - (onMachine.get(x.name) ?? 0)), 0);
  const repoRoom = new Map<string, number>();
  // A PR being opened, or waiting for a checkout to open, goes first: each keeps a checkout it may use from new work.
  const kept = openingsAwaitingCheckout({ db: c.db, home: c.home }, now);
  // Workstreams (src/tasks/streams.ts): the workers and checkouts each stream holds here, and General's. A worker
  // machine's workers aren't shared out: any ticket it can run may take one, up to its stream's cap.
  const ready = readyTickets(c.db, now);
  // A held stream starts no new work (follow-through on its open PRs too, when held with --all), and below autonomy 2
  // what the lead queued waits for the person (src/tasks/autonomy.ts).
  const all = listStreams(c.db);
  const readyById = new Map(ready.map((t) => [t.id, t]));
  const streams = new StreamRoom(c.db, c.cfg.maxWorkers, ready, all, away, {
    skip: (s, t) =>
      startBlock(c.db, c.cfg, s ? (all.find((x) => x.name === s) ?? null) : null, t, {
        followThrough: prFollowThrough(c.db, readyById.get(t.id) ?? null) !== null,
      }),
  });
  const waits = (t: Ticket, text: string) => {
    report.waiting.push(t.id);
    if (routeNoted.get(t.id) !== text) {
      routeNoted.set(t.id, text);
      c.log.info("conductor.no_route", `${t.id} waits: ${text}`, { task: t.id });
    }
  };
  for (const t of streams.order(ready)) {
    // Preparing work earlier in this pass may have moved this ticket (parked or cancelled what it filed).
    const cur = tickets.get(c.db, t.id);
    if (!cur || !waitsForWorker(cur)) continue;
    if (room <= 0) {
      report.waiting.push(t.id);
      continue;
    }
    const stream = streams.streamOf(t);
    const stopped = streams.skip(t);
    if (stopped) {
      waits(t, stopped);
      continue;
    }
    const capped = streams.capped(stream);
    if (capped) {
      waits(t, capped);
      continue;
    }
    // This machine: a worker its stream (or General) may take, a free checkout, and Docker room. Without them, a
    // worker machine with room that can run it still may.
    const worker = streams.worker(stream);
    const why: string[] = [];
    let hubRoom = true;
    if ("why" in worker) {
      hubRoom = false;
      why.push(worker.why);
    } else if (hubFree <= 0) {
      hubRoom = false;
      why.push(`this machine is running its ${c.cfg.maxWorkers} worker(s)`);
    }
    // This machine's checkout pool limits only the work that runs here; a worker machine keeps its own.
    let key = "";
    const groups = t.repo ? streams.groups(stream, t.repo) : [];
    // The checkout its last run kept (it stopped to ask) still has that run's agent in it: it resumes once it's gone.
    if (t.repo && hubRoom && slotOfTicket(c.db, t.id) && lastRunStillIn(c.db, t.id, now)) {
      hubRoom = false;
      why.push("its last run is still finishing in its checkout");
    }
    if (t.repo && hubRoom) {
      const r = findRepo(c.db, t.repo);
      key = `${t.repo}\u0000${groups.join("\u0001")}`;
      const keeps = kept.filter((k) => k.repo === t.repo && k.groups.some((g) => groups.includes(g))).length;
      if (!repoRoom.has(key)) repoRoom.set(key, r ? capacity(c.db, t.repo, groups) - keeps : 0);
      if ((repoRoom.get(key) ?? 0) <= 0) {
        hubRoom = false;
        why.push(
          `${t.repo}'s checkouts here${stream ? ` that stream ${stream} may use` : ""} are all busy${keeps ? ` or kept for ${keeps} PR(s) being opened` : ""}`,
        );
      }
    }
    // Docker's disk under its floor: no checkout work starts here (a worker machine has its own Docker).
    const dockerFull = hubRoom && t.repo ? dockerRoom(pc, now) : null;
    if (dockerFull) {
      hubRoom = false;
      why.push(dockerFull);
    }
    // The first machine with room, the labels it needs, and a configuration it can run. A worker machine runs only what
    // it has set up (its harness, its logins and keys, a server with the model), unless the hub supplies the key.
    let candidates = hubRoom ? machines : nodes;
    let chosen: {
      machine: (typeof machines)[number];
      picked: Picked;
    } | null = null;
    for (;;) {
      const place = placeTicket(
        candidates,
        t,
        onMachine,
        c.cfg.maxWorkers,
        (m) => (t.repo ? unhealthy(c.db, m.name, t.repo, now) : null) ?? placementRuledOut(c.home, t, m),
      );
      if (!place.machine) {
        if (!chosen && place.why && (hubRoom || candidates.length)) why.push(place.why);
        break;
      }
      const m = place.machine;
      const node = m.kind === "node" ? m : null;
      const picked = routeForTicket(
        node ? { ...c, available: (h) => (node.harnesses ?? []).includes(h) } : c,
        t,
        blocked,
        node ? (r) => nodeCanRun(node, r) : undefined,
        node ? (r) => node.connections?.[accountOf(r)]?.custom === true : undefined,
      );
      if (picked.route) {
        chosen = { machine: m, picked };
        break;
      }
      why.push(machines.length > 1 ? `on ${m.name}, ${picked.why}` : picked.why);
      candidates = candidates.filter((x) => x.name !== m.name);
    }
    if (!chosen) {
      waits(t, why.join("; ") || "no machine");
      continue;
    }
    // Work held back and prepared first (src/conductor/small.ts): a module's (the fit module's research, plan or split
    // for work nothing clears), or code bound for a small model, planned by a frontier model first.
    const held = prepareFirst(c, t, { route: chosen.picked.route, choice: chosen.picked.choice ?? null });
    if (held) {
      c.log.info("conductor.prepare", `${t.id}: ${held}`, { task: t.id });
      continue;
    }
    // Work tied to a PR starts only while the PR is open: one read of its state (a failed read starts it anyway).
    // Gone, it goes to the lead instead, and no attempt is spent.
    if (prGoneBeforeStart(c, actor, t)) continue;
    const place = { machine: chosen.machine };
    const picked = chosen.picked;
    const onNode = place.machine.kind === "node";
    const ok = onNode
      ? startOnNode(c, t, actor, policy, now, picked, place.machine.name)
      : await startOne(c, t, actor, policy, now, picked, groups);
    if (ok) {
      report.started.push(t.id);
      // Which advisor chose the role it runs as (an experiment on its stage), and which chose its configuration, so
      // what each measures can find the run.
      if (picked.role?.advice)
        event(c.db, actor, "role_advised", t.id, {
          by: picked.role.advice.by,
          note: picked.role.advice.note,
          role: picked.role.role,
          stage: picked.role.stage,
          ...(picked.role.workflow ? { workflow: picked.role.workflow } : {}),
          ...(picked.role.advice.tag ? { tag: picked.role.advice.tag } : {}),
        });
      for (const a of (picked.steps ?? []).filter((s) => s.changed || s.tag || s.variant))
        event(c.db, actor, "route_advised", t.id, {
          by: a.by,
          note: a.note,
          route: routeText(picked.route),
          ...(a.tag ? { tag: a.tag } : {}),
          ...(a.variant ? { variant: a.variant } : {}),
        });
      // Every routing decision, with what it chose among and the chance it had (docs/plans/matching.md).
      if (picked.choice) event(c.db, actor, "route_chosen", t.id, picked.choice);
      room--;
      if (!onNode) hubFree--;
      streams.took(stream, onNode || "why" in worker ? null : worker.via);
      started(picked.route, picked.account);
      onMachine.set(place.machine.name, (onMachine.get(place.machine.name) ?? 0) + 1);
      if (t.repo && !onNode) repoRoom.set(key, (repoRoom.get(key) ?? 1) - 1);
    } else report.failed.push(t.id);
  }
  // 4. News about what isn't happening (src/tasks/drive.ts): streams with nothing going, chains whose blocker
  // isn't moving, planned work parked, holds past their date. Plain code; it wakes the lead only where the level says.
  driveTick(c, now);
  // Again after claiming, so a ticket claimed in this tick has its loop's run from it.
  if (report.started.length) loopPass(c);
  return report;
}

const installed = new Map<HarnessName, boolean>();
/** Whether a harness's CLI is installed, checked once per conductor. */
export function harnessInstalled(c: Pick<ConductorCtx, "cfg" | "available">, h: HarnessName): boolean {
  if (c.available) return c.available(h);
  if (!installed.has(h)) installed.set(h, harnessOnPath(h));
  return installed.get(h) as boolean;
}

/** What a run starts on: its configuration and connection, the advisor that chose the configuration, the decision
 *  behind it (null for a script role, which starts no agent), and the role, stage and workflow it runs as
 *  (src/tasks/stage-roles.ts). */
export type Picked = {
  route: Route;
  account: string;
  advice?: RouteAdvised | null;
  /** Every route advisor that answered, in the chain's order. */
  steps?: RouteAdvised[];
  choice?: RouteChoice | null;
  role?: RoleChoice;
};
/** The version of its role a run starts as: the last advisor's that gave one. */
const variantOf = (p: Picked | undefined) => p?.steps?.findLast((s) => s.variant)?.variant ?? null;

/** The role and route a ticket's worker runs on. The role: chosen for the stage it runs (its own role, its workflow's,
 *  the stage's), which an advisor may replace for an experiment. The route: its own model if it names one, else its
 *  role's routes, the first whose harness is installed and whose connection (or model there) isn't held. With no routes
 *  set, the legacy `harness` setting, unchecked. `fits`: on a worker machine, whether it has the configuration set up;
 *  `ownServer`: whether its connection is a server that machine runs (one this machine's discovery can't see, so it
 *  can't tell a server from a hosted catalog). */
export function routeForTicket(
  c: Pick<ConductorCtx, "db" | "cfg" | "home" | "available">,
  t: Ticket,
  blocked: (account: string, route: Route) => string | null,
  fits?: (r: Route) => string | null,
  ownServer?: (r: Route) => boolean,
): Required<Picked> | { route: null; why: string } {
  const choice = chooseRole(c, { ticket: t, advise: true });
  const role = choice.role;
  // A script role starts no agent: no model to pick, and no hold, switch or cap that applies to one.
  if (isScript(c.home, role))
    return { route: SCRIPT_ROUTE, account: accountOf(SCRIPT_ROUTE), advice: null, steps: [], choice: null, role: choice };
  const p = routeForWork(
    c.cfg,
    c.home,
    { role, stage: choice.stage, model: t.model, labels: t.labels },
    {
      installed: (h) => harnessInstalled(c, h),
      held: blocked,
      fits,
      ownServer,
      advise: { db: c.db, cfg: c.cfg, home: c.home, role, ticket: t },
    },
  );
  return p.route ? { route: p.route, account: p.account, advice: p.advice, steps: p.steps, choice: p.choice, role: choice } : p;
}

/** Whether `role` is a script role (src/roles/roles.ts); a role that doesn't load isn't. */
function isScript(home: ConductorCtx["home"], role: string): boolean {
  try {
    return loadRole(home, role).script !== null;
  } catch {
    return false;
  }
}

/** The role, stage and workflow a run's workers row keeps. */
const ranAs = (r: RoleChoice | undefined) => ({ role: r?.role ?? null, stage: r?.stage ?? null, workflow: r?.workflow ?? null });

const adapterOf = (account: string) => {
  try {
    return adapter(account.split("/")[0] as string);
  } catch {
    return null;
  }
};

/** What the conductor says when it holds a connection, or one model of it (`account` is then `connection/model`). */
function heldMessage(account: string, held: Hold): string {
  const who = account === "claude" ? "Claude Code" : account.includes("/") ? account : harnessLabel(account);
  const rest = `Roles with another route fall through to it; radar resume ${account} ends the hold now.`;
  const checks = adapterOf(account)?.limitCheck
    ? " Radar checks every 5 minutes whether it has lifted (a one-word request), and starts work on it again as soon as it has."
    : "";
  if (held.kind === "limit") {
    if (!held.resets)
      return `not starting work on ${who}: it hit a limit that doesn't say when it resets, such as a spend cap (${held.why}).${checks} One worker tries at ${local(held.until)}; each try that meets it again doubles the wait, up to ${LIMIT_HOLD_MAX_MS / 3600_000} hours. Once the person has raised it, radar resume ${account} starts work on it again. Roles with another route fall through to it.`;
    return held.resets > held.until
      ? `not starting work on ${who}: it hit a usage limit (${held.why}).${checks} One worker tries at ${local(held.until)} in case it was lifted early, and every hour after until ${local(held.resets)}. ${rest}`
      : `not starting work on ${who} until ${local(held.until)}: it hit a usage limit (${held.why}).${checks} ${rest}`;
  }
  if (held.kind === "login")
    return `not starting work on ${who}: it isn't logged in (${held.why}). The person is asked in their inbox to log in; their answer (or radar resume ${account}) starts work on it again. Meanwhile one tries at ${local(held.until, "time")}, and each try that finds it still logged out doubles the wait, up to ${LOGIN_HOLD_MAX_MS / 3600_000} hours. Roles with another route fall through to it.`;
  return `not starting work on ${who} until ${local(held.until)}: the last ${CRASH_RUN} died within seconds having spent nothing (${held.why}). One try after that. ${rest}`;
}

/** What a claim names about the run it starts: its connection and configuration. */
const onRoute = (p: Picked) => ({ account: p.account, route: routeText(p.route) });

async function startOne(
  c: ConductorCtx,
  t: Ticket,
  actor: Actor,
  policy: { maxAttempts: number; retryBaseMs: number },
  now: number,
  picked?: Picked,
  groups?: Groups,
): Promise<boolean> {
  const log = c.log.with({ task: t.id, ...(t.repo ? { repo: t.repo } : {}) });
  const pc = { db: c.db, home: c.home, log, actor, budget: c.cfg.budget };
  const { epoch } = claim(c.db, actor, t.id, `worker-${t.id}`, c.cfg.leaseMs, now, picked ? onRoute(picked) : undefined);
  const fail = (stage: string, e: unknown) => {
    const why = `${stage}: ${e instanceof Error ? e.message : String(e)}`;
    if (t.repo) releaseSlot(pc, t.id);
    const after = release(c.db, actor, t.id, epoch, { to: "todo", error: why }, policy, now);
    log.error(
      "conductor.start_failed",
      `${why} (attempt ${after.attempts}/${policy.maxAttempts}${after.status === "backlog" ? ", parked for a human" : ""})`,
    );
    return false;
  };

  let cwd = c.home.context;
  let env: Record<string, string> = { RADAR_TICKET: t.id };
  if (t.repo) {
    try {
      const slot = lease(pc, t.id, { deps: false, ...(groups?.length ? { groups } : {}) });
      cwd = slot.path;
      env = slotEnv(slot, t.id);
    } catch (e) {
      if (e instanceof PoolFull) {
        // capacity() said there was room, so a race (or its own checkout's last run is still in it): give the claim
        // back without counting an attempt.
        release(c.db, actor, t.id, epoch, { to: "todo" }, policy, now);
        log.info("conductor.wait", e.message);
        return false;
      }
      if (e instanceof SlotBroken) {
        // The checkout failed, not the ticket: it's marked broken (radar doctor) and the next tick tries another.
        release(c.db, actor, t.id, epoch, { to: "todo" }, policy, now);
        log.warn("conductor.slot_broken", e.message);
        return false;
      }
      return fail("lease", e);
    }
  }
  env = {
    ...c.baseEnv,
    ...env,
    RADAR_HOME: c.home.root,
    RADAR_EPOCH: String(epoch),
    ...(picked ? { RADAR_ROUTE: routeText(picked.route) } : {}),
  };
  try {
    const w = await c.launcher.start({
      label: t.id,
      title: paneTitle(t),
      group: "workers",
      cwd,
      env,
      command: c.workCommand(t.id, epoch),
      owner: { kind: "worker", ticket: t.id, epoch },
    });
    tx(c.db, () => {
      workers.insert(c.db, {
        ticket: t.id,
        epoch,
        tab_id: w.tabId,
        pane_id: w.paneId,
        cwd,
        started_at: now,
        route: picked ? routeText(picked.route) : null,
        account: picked?.account ?? null,
        machine: LOCAL,
        variant: variantOf(picked),
        ...ranAs(picked?.role),
      });
      tickets.patch(c.db, t.id, { last_machine: LOCAL });
    });
    log.info(
      "conductor.start",
      `started worker in pane ${w.paneId ?? "?"}${t.repo ? ` (slot ${slotOfTicket(c.db, t.id)?.idx})` : ""}${picked ? ` on ${routeText(picked.route)}` : ""}`,
      { epoch },
    );
    return true;
  } catch (e) {
    return fail("launch", e);
  }
}

/** What a run on a worker machine may spend: what's left under its connection's tightest cap, split between the runs
 *  on that connection now (this one included). The hub keeps the real count; this only bounds what a node cut off
 *  from the hub can spend before it reports. Null when the connection has no cap. */
export function runSpendLimit(c: Pick<ConductorCtx, "db" | "cfg">, account: string, now = nowMs()): number | null {
  const left = budgetsOf(c.db, c.cfg, account, now).map((b) => Math.max(0, b.usd - b.spent));
  if (!left.length) return null;
  const runs = runsOnAccount(c.db, account);
  return Math.min(...left) / Math.max(1, runs);
}

/** Hands a ticket to a worker machine: claims it as for a worker here, then records the assignment its node picks up
 *  on its next poll (src/node/assign.ts). No tab, no checkout here: the node has its own. */
function startOnNode(
  c: ConductorCtx,
  t: Ticket,
  actor: Actor,
  policy: { maxAttempts: number; retryBaseMs: number },
  now: number,
  picked: Picked,
  machine: string,
): boolean {
  const log = c.log.with({ task: t.id, ...(t.repo ? { repo: t.repo } : {}) });
  const { epoch } = claim(c.db, actor, t.id, `worker-${t.id}`, c.cfg.leaseMs, now, onRoute(picked));
  try {
    // Its checkout is on the node (cwd says where, for people reading the row).
    workers.insert(c.db, {
      ticket: t.id,
      epoch,
      tab_id: null,
      pane_id: null,
      cwd: `${machine}:`,
      started_at: now,
      route: routeText(picked.route),
      account: picked.account,
      machine,
      variant: variantOf(picked),
      ...ranAs(picked.role),
    });
    tickets.patch(c.db, t.id, { last_machine: machine });
    assign(c, t, epoch, machine, runSpendLimit(c, picked.account, now));
    log.info("conductor.start", `handed ${t.id} to ${machine} on ${routeText(picked.route)}`, { epoch });
    return true;
  } catch (e) {
    const after = release(
      c.db,
      actor,
      t.id,
      epoch,
      { to: "todo", error: `handing it to ${machine}: ${(e as Error).message}` },
      policy,
      now,
    );
    endWorker(c.db, t.id, epoch, "failed", now); // its row, if it got one, ends with the claim
    log.error(
      "conductor.start_failed",
      `couldn't hand ${t.id} to ${machine}: ${(e as Error).message} (attempt ${after.attempts}/${policy.maxAttempts})`,
    );
    return false;
  }
}

const PROCESS_SWEEP_MS = 5 * 60_000;
/** How long after a run ends its processes are its worker's to stop: after that, the sweep stops them. */
const PROCESS_GRACE_MS = 2 * 60_000;
let processesSweptAt = Number.NEGATIVE_INFINITY;

/** Stops the processes of runs on this machine that ended more than PROCESS_GRACE_MS ago, at most once every
 *  PROCESS_SWEEP_MS: what a worker that died couldn't stop itself. Never waits and never throws. */
function leftoverProcessesSoon(c: ConductorCtx, now: number): void {
  if (now - processesSweptAt < PROCESS_SWEEP_MS && now >= processesSweptAt) return;
  processesSweptAt = now;
  sweepRunProcesses((ticket, epoch) => {
    const w = workers.get(c.db, { ticket, epoch });
    return !!w?.ended_at && now - w.ended_at >= PROCESS_GRACE_MS && (w.machine ?? LOCAL) === LOCAL;
  })
    .then((gone) => {
      if (gone.length)
        c.log.info(
          "conductor.leftovers",
          `stopped ${gone.length} process(es) that runs which ended left running: ${gone
            .slice(0, 5)
            .map((p) => `${p.ticket} run ${p.epoch}: ${redact(p.command.slice(0, 60))}`)
            .join("; ")}`,
        );
    })
    .catch(() => {});
}

/** How long a stopping conductor waits for the jobs still running beside it. */
const STOP_GRACE_MS = 10_000;

/** Runs `tick` every cfg.tickMs until `signal` aborts. Logs a one-line summary whenever something happened. */
export async function runConductor(c: ConductorCtx, signal: AbortSignal): Promise<void> {
  const startedAt = nowMs();
  c.log.info("conductor.up", `watching the queue every ${c.cfg.tickMs / 1000}s (max ${c.cfg.maxWorkers} workers)`);
  // Services a crashed run left behind (compose projects named for a checkout no one holds) go now.
  sweepCompose(heldComposeProjects(c.db), c.log, freeCheckouts(c.db));
  sweepLeftovers(c.db, c.log);
  let seenConfig = followConfig(c.home, c.cfg, 0);
  while (!signal.aborted) {
    try {
      // Settings changed in the UI (routes, a PR's default, the worker cap) apply from the next tick.
      const before = seenConfig;
      seenConfig = followConfig(c.home, c.cfg, seenConfig, (e) =>
        c.log.warn("config.invalid", `config.json didn't load, so the settings in use stay: ${e.message}`),
      );
      if (before && seenConfig !== before) c.log.info("config.reloaded", "settings changed: using them from now on");
      writeHeartbeat(c.home, startedAt);
      const r = await tick(c);
      // Beside the loop, which never waits on a git host or a service (src/conductor/jobs.ts).
      void startJob(c, { name: "pr.watch", run: async () => void (await c.prWatcher?.tick()) });
      void runJobs(c);
      try {
        foldLead(c); // Radar's own conversation into the usage ledger (src/usage/lead.ts), every few minutes
      } catch (e) {
        c.log.warn("usage.lead_fold_failed", (e as Error).message);
      }
      void startJob(c, { name: "lead.wake", run: async () => void (await c.waker?.tick()) });
      if (r.reaped.length || r.started.length || r.failed.length || r.closedTabs)
        c.log.info(
          "conductor.tick",
          `started ${r.started.length}, reaped ${r.reaped.length}, failed ${r.failed.length}, waiting ${r.waiting.length}, tabs closed ${r.closedTabs}`,
        );
    } catch (e) {
      c.log.error("conductor.tick_failed", e instanceof Error ? (e.stack ?? e.message) : String(e));
    }
    await new Promise<void>((res) => {
      const t = setTimeout(res, c.cfg.tickMs);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          res();
        },
        { once: true },
      );
    });
  }
  await jobsEnded(STOP_GRACE_MS);
  clearHeartbeat(c.home);
  c.log.info("conductor.down", "stopped");
}

/** `radar resume`: workers start again after a hold, on every connection, on one (`account`, its models' holds
 *  included), or on one model of it (`model`); the others keep theirs. Returns what the hold was, or null when there
 *  was none. */
export function resumeWorkers(db: Db, actor: Actor, account?: string, model?: string | null): string | null {
  const now = nowMs();
  const held =
    account && !model ? (heldNow(db, now, [account]).find((h) => h.account === account) ?? null) : agentsFailing(db, now, account, model);
  if (account) liftHold(db, actor, account, "radar resume", held?.why, model);
  else event(db, actor, "workers_resumed", null, held ? { was: held.why } : {});
  return held ? held.why : null;
}
