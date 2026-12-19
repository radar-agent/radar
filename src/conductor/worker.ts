// `radar work <id> --epoch <n>`: what runs in a worker's tab. It holds the claim (heartbeats), brings the slot's
// dependencies up to date in plain view, runs the agent, and when the agent exits makes sure the claim and slot are
// handed back however it ended, through `finish` (src/tasks/finish.ts), the same hand-back `radar done` uses. `runWorker`
// (worker-api.ts) runs this loop with the local API.
//
// The run loop (runAgent) talks to the hub only through WorkerApi (src/conductor/worker-api.ts): on the hub itself
// that's direct function calls; on a worker machine it's HTTP through its node (src/node/). Everything that needs the
// database (compiling the context, the claim, the review gate, the PR) happens on the hub; the checkout, the agent and
// the stuck detector run where the code is.

import { forgeRepo } from "../forge/hosts.ts";
import { MEDIA_BRANCH } from "../forge/media.ts";
import { forgeAdapter } from "../forge/registry.ts";
import { forgeFor } from "../forge/router.ts";
import {
  type GateResult,
  gate,
  passNote,
  REVIEW_TIMEOUT_MS,
  type Reviewers,
  realReviewers,
  roundBrief,
  VERIFY_TIMEOUT_MS,
  workBase,
} from "../review/gate.ts";

/** Who reviews a worker's change in the gate: the real reviewers; incident replays put their own here. */
export const gateReviewers = { make: realReviewers };

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Actor, Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import { eventCount, handedBack as handedBackRun, lastHandback, lastStuckStop } from "../data/queries/conductor.ts";
import * as prs from "../data/tables/prs.ts";
import * as tickets from "../data/tables/tickets.ts";
import * as workers from "../data/tables/workers.ts";
import { isAgentDown } from "../harness/down.ts";
import { type Harness, NO_USAGE } from "../harness/harness.ts";
import { QUICK_CRASH_MS, quickAgain } from "../harness/holds.ts";
import { harnessByName } from "../harness/index.ts";
import { hookEnv, StreamFold } from "../harness/kit.ts";
import { mcpFor } from "../harness/mcp.ts";
import { isSmall } from "../harness/pick.ts";
import { adapter } from "../harness/registry.ts";
import { parseRoute } from "../harness/routes.ts";
import { wrap } from "../harness/transcript.ts";
import { type Ask, createAsk, type NewAsk } from "../inbox/asks.ts";
import { type AgentEnvSpec, agentEnv } from "../lib/agent-env.ts";
import type { Logger } from "../lib/log.ts";
import { exposed, redact, setKnown } from "../lib/redact.ts";
import { leftBy, stopProcesses } from "../lib/run-processes.ts";
import { local, nowMs } from "../lib/time.ts";
import { markUnhealthy, unhealthy } from "../machines/health.ts";
import { listMachines } from "../machines/machines.ts";
import { recentSteps } from "../policy/stuck.ts";
import { LandError, type Landed, landTicket } from "../pool/land.ts";
import { ensureDeps, PoolFull, releaseSlot, type Slot, slotEnv, slotOfTicket, withCheckout } from "../pool/pool.ts";
import { findRepo, landedBy, landing, type Repo } from "../pool/repos.ts";
import { prepareCheckout, resolveEnv, SetupFailed, STEP_TIMEOUT, stepEnv } from "../pool/steps.ts";
import { pushFastForward } from "../pool/trunk.ts";
import { openTicketPr, PUSH_TIMEOUT_MS } from "../prs/prs.ts";
import { loadRole } from "../roles/roles.ts";
import { endWorker, finish, stopRequest, type WorkerCtx } from "../tasks/finish.ts";
import { decide, LOOP_DEFAULTS } from "../tasks/loop.ts";
import { riskOf } from "../tasks/risk.ts";
import { getTicket, patchTicket, setStatus, type Ticket } from "../tasks/tickets.ts";
import { LiveTracker } from "../usage/live-context.ts";
import { paneTitle } from "./conductor.ts";
import { doneInReply, handBackFromReply } from "./handback.ts";
import { askSetup } from "./person-asks.ts";
import { runScript } from "./script.ts";
import { silence } from "./silence.ts";
import { checkChange, escalate, movesUp, routeOfRun, specOf } from "./small.ts";
import type { Beat, RunEnd, WorkerApi } from "./worker-api.ts";

export type { WorkerCtx };

/** An ask filed by a worker. One about its own running ticket hands the ticket back to wait on the answer
 * (`outcome` "asked"): its checkout frees up once the agent exits (it may still have processes in it), and the last
 * answer puts it back on the queue by itself (`requeueAnswered`, src/inbox/asks.ts). Not once it has handed back with
 * `radar done`: the review gate still has to run on the change. */
export function askFromWorker(c: WorkerCtx, actor: Actor, a: NewAsk, run: { ticket?: string | null; epoch?: number | null }): Ask {
  const ask = createAsk(c.db, actor, a);
  const id = a.ticket;
  if (!id || run.ticket !== id || !run.epoch) return ask;
  const handedBack = handedBackRun(c.db, id, run.epoch);
  if (handedBack || getTicket(c.db, id)?.status !== "in_progress") return ask;
  if (finish(c, actor, id, run.epoch, "review", { handoff: `Asked: ${ask.question} (${ask.id})`, keepSlot: true })) {
    tickets.patch(c.db, id, { outcome: "asked" });
    event(c.db, actor, "outcome", id, { outcome: "asked", ask: ask.id });
  }
  return ask;
}

/** Records how the agent exited; returns whether it died quick (within seconds, having spent nothing: the agent's
 *  fault, not the ticket's). The conductor holds new starts on these (conductor.ts). */
export function recordExit(
  c: Pick<WorkerCtx, "db">,
  id: string,
  e: { code: number; ms: number; usd: number; why: string; stopped?: boolean; script?: boolean; account?: string; route?: string },
): boolean {
  // A script's run is never a quick death: it starts no agent, so its failing says nothing about one.
  const quick = e.code !== 0 && !e.stopped && !e.script && e.ms < QUICK_CRASH_MS && e.usd === 0;
  event(c.db, `agent:worker-${id}`, "agent_exit", id, {
    code: e.code,
    ms: e.ms,
    usd: e.usd,
    quick,
    ...(e.why && e.code !== 0 ? { why: e.why } : {}),
    ...(e.account ? { account: e.account, route: e.route } : {}),
  });
  return quick;
}

/** Hands the ticket back after the agent exited without doing so itself: a clean exit goes to review for a human, a
 *  crash back to the queue as a failed attempt, unless the agent itself was down (a limit, a lost login), however long
 *  the run had gone: the work so far stays on the branch, and the ticket loses no attempt. A quick death right after
 *  another on the same connection is the connection failing (quickAgain), so it costs no attempt either. `unapplied`:
 *  why the `radar done` in its final message wasn't applied (handBackFromReply). */
export function handBackExit(
  c: WorkerCtx,
  id: string,
  epoch: number,
  e: { code: number; why: string; quick: boolean; lastWords?: string; unapplied?: string },
): Ticket | null {
  if (e.code === 0)
    return finish(c, `agent:worker-${id}`, id, epoch, "review", { handoff: exitedWithoutDone(id, e.lastWords ?? "", e.unapplied) });
  const account = e.quick ? workers.get(c.db, { ticket: id, epoch })?.account : null;
  return finish(c, `agent:worker-${id}`, id, epoch, "todo", {
    error: `agent exited with code ${e.code}${e.why ? `: ${e.why}` : ""}`,
    agentDown: isAgentDown(e.why) || (!!account && quickAgain(c.db, account)),
    quick: e.quick,
  });
}

/** The environment the agent runs with: the allowlist (src/lib/agent-env.ts) plus its checkout's variables (slotEnv)
 *  set by name, since the allowlist passes RADAR_* but not COMPOSE_PROJECT_NAME. */
export function agentRunEnv(
  spec: AgentEnvSpec | "custom",
  slot: Slot | null | undefined,
  id: string,
  extra: Record<string, string | undefined>,
  o: { pass?: string[]; from?: NodeJS.ProcessEnv } = {},
): Record<string, string> {
  return agentEnv(spec, { ...(slot ? slotEnv(slot, id) : {}), ...extra }, o);
}

/** The handoff for a run that ended cleanly without `radar done`. Its last words are kept, since they're often its
 *  report; a small model can write the `radar done` command in its reply instead of running it. `unapplied`: why
 *  Radar didn't apply the one in its final message. */
export function exitedWithoutDone(id: string, lastWords: string, unapplied?: string): string {
  const said = lastWords.trim();
  return [
    unapplied
      ? `The agent ended with a \`radar done\` written in its reply instead of run, and Radar didn't apply it: ${unapplied}. Its report is below, unchecked; check its branch and tab.`
      : doneInReply(said, id)
        ? "The agent ended with a `radar done` command that never reached Radar: it wrote the command in its reply instead of running it, or running it failed. Its report is below, unchecked; check its branch and tab."
        : "The agent exited without calling `radar done`; check its branch and tab.",
    said ? `What it last said:\n${said.slice(-2000)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The hub's side of a run's end: the review gate when the agent handed code back (in `cwd`, a checkout of its
 *  branch), the stuck detector's stop, or the exit's own hand-back. Returns where the ticket went. */
export function finishRun(
  c: WorkerCtx,
  id: string,
  epoch: number,
  e: RunEnd & { quick: boolean },
  beat: (ms?: number) => void = () => {},
): void {
  const log = c.log.with({ task: id });
  // A run that handed its ticket back while its agent ran on (it stopped to ask) kept its checkout until now, whatever
  // the ticket has done since (answered, moved, closed): it goes back now, unless the ticket runs again and it's that
  // run's, or a process borrowed it.
  const cur = getTicket(c.db, id);
  const kept = slotOfTicket(c.db, id);
  if (cur && cur.status !== "in_progress" && kept && kept.holder_pid === null)
    releaseSlot({ db: c.db, home: c.home, log, actor: `agent:worker-${id}`, budget: c.cfg.budget }, id);
  let pending = lastHandback(c.db, id, epoch);
  // A clean exit whose final message holds the `radar done` it meant to run is handed back from there, as if it had run
  // it (src/conductor/handback.ts); one Radar can't apply is parked below, saying why.
  let unapplied: string | undefined;
  if (!pending && e.code === 0 && !e.stopped && !e.script && e.reply && cur?.status === "in_progress" && cur.claim_epoch === epoch) {
    const r = handBackFromReply({ ...c, actor: `agent:worker-${id}` }, id, epoch, e.reply, e.cwd);
    if (r)
      log.info(
        "worker.handback_from_reply",
        r.applied ? "applied the radar done in its reply" : `didn't apply the radar done in its reply: ${r.why}`,
      );
    if (r && !r.applied) unapplied = r.why;
    if (r?.applied) {
      pending = lastHandback(c.db, id, epoch);
      if (!pending) return;
    }
  }
  // An agent stopped for lingering after it handed back still handed back: its hand-back goes on.
  if (pending && (!e.stopped || e.stopKind === "idle") && e.cwd) {
    const p = pending as { handoff: string };
    if (runGate(c, id, epoch, e.cwd, p.handoff, beat, log)) return;
  }
  // The machine couldn't ready the checkout (its setup, services or health check): not the agent's fault, so no
  // attempt is spent. Blamed on the ticket's branch, only the ticket waits; blamed on the machine, the machine is ruled
  // out for the repo for a while and the ticket goes elsewhere at once (src/machines/health.ts).
  if (e.stopKind === "setup" && e.setup) {
    const t = getTicket(c.db, id);
    const machine = workers.get(c.db, { ticket: id, epoch })?.machine ?? "local";
    let retryAt: number | undefined;
    if (t?.repo) {
      const repo = t.repo;
      // Machines that could take the repo's work instead: with none, this one is never ruled out for it.
      const elsewhere = listMachines(c.db)
        .filter((m) => m.name !== machine && m.online && m.enabled && !m.refused && !unhealthy(c.db, m.name, repo))
        .map((m) => m.name);
      const blame = markUnhealthy(c.db, machine, repo, e.setup.step, e.setup.output, id, elsewhere.length > 0);
      // Ruled out with nowhere else to go, the ticket also waits on its own, so the machine's next try is another's.
      if (blame.on === "ticket") retryAt = blame.retry;
      else if (blame.stops) retryAt = Math.max(blame.ticketRetry, blame.retry + 60_000);
      event(c.db, `machine:${machine}`, "setup_failed", id, {
        machine,
        repo,
        step: e.setup.step,
        output: e.setup.output.slice(-1500),
        retry_at: blame.retry,
        blame: blame.on,
        spread: blame.spread,
        elsewhere,
        ...(blame.stops ? { stops: true } : {}),
      });
      // The repo's work waits for this machine: only the person can fix it, so they're asked (once).
      if (blame.stops && blame.first)
        askSetup(c.db, { machine, repo, step: e.setup.step, output: e.setup.output, tickets: blame.tickets, retry: blame.retry });
    }
    const after = finish(c, `agent:worker-${id}`, id, epoch, "todo", { error: `${e.why} on ${machine}`, agentDown: true, retryAt });
    if (!after) endWorker(c.db, id, epoch, "done");
    return;
  }
  // A small model past its time limit: its commits stay on the branch, and the ticket moves to a frontier model
  // (src/conductor/small.ts). Not the ticket's fault, so no attempt is spent.
  if (e.stopKind === "time") {
    const moved = escalate(c.db, id, routeOfRun(c.db, id, epoch) ?? "a small model", `it ran past its time limit (${e.stopped})`);
    const after = finish(c, `agent:worker-${id}`, id, epoch, "todo", {
      error: `stopped: ${e.stopped}`,
      agentDown: true,
      handoff: moved || `The last run was stopped (${e.stopped}). Its commits are on the branch; start from them.`,
    });
    if (!after) endWorker(c.db, id, epoch, "done");
    return;
  }
  // Stopped because the lead or the person asked: the ticket goes where they said, its uncommitted work saved as a WIP
  // commit on its branch (finish), and no attempt is spent. Taken back while it ran: already handed on, nothing to do.
  if (e.stopKind === "requested") {
    const req = stopRequest(c.db, id, epoch);
    const after = req ? finish(c, req.by as Actor, id, epoch, req.to, { handoff: req.handoff }) : null;
    if (!after) endWorker(c.db, id, epoch, "stopped");
    return;
  }
  if (e.stopKind === "taken") {
    endWorker(c.db, id, epoch, "taken back");
    return;
  }
  // Stopped for going silent (a hung tool, a retry loop, a prompt no one answers): back to the queue as a failed
  // attempt, its commits kept on the branch, unless what it said last shows the agent itself was down.
  if (e.stopped && e.stopKind === "idle") {
    const after = finish(c, `agent:worker-${id}`, id, epoch, "todo", {
      error: `stopped: ${e.stopped}`,
      agentDown: isAgentDown(e.why),
      handoff: `The last run was stopped because ${e.stopped}. Its commits are on the branch; start from them. Don't start anything that waits for input, or runs for long without printing.`,
    });
    if (!after) endWorker(c.db, id, epoch, "failed");
    return;
  }
  // Stopped at its spending limit, or for losing the hub: neither is the ticket's fault, so no attempt is spent. (A
  // cut-off run's end rarely reaches the hub before its claim moves on; when it does, the work so far is on its branch.)
  if (e.stopped && (e.stopKind === "spend" || e.stopKind === "cut-off")) {
    const after = finish(c, `agent:worker-${id}`, id, epoch, "todo", {
      error: `stopped: ${e.stopped}`,
      agentDown: true,
      handoff: `The last run was stopped (${e.stopped}). Its commits are on the branch; start from them.`,
    });
    if (!after) endWorker(c.db, id, epoch, "done");
    return;
  }
  // A script that handed the work on by an exit its role names (`exits: 2=handed-on`): back to the queue for the next
  // role in line, as planned, so nothing failed and no attempt is spent.
  const scriptRole = e.script ? (workers.get(c.db, { ticket: id, epoch })?.role ?? "script") : "";
  if (e.script && !e.stopped && e.scriptExit !== undefined && scriptExits(c, scriptRole)[e.scriptExit] === "handed-on") {
    event(c.db, `agent:worker-${id}`, "script_handed_on", id, {
      epoch,
      role: scriptRole,
      exit: e.scriptExit,
      printed: e.lastWords.trim().slice(-1500),
    });
    const after = finish(c, `agent:worker-${id}`, id, epoch, "todo", {
      agentDown: true,
      handoff: [
        `The ${scriptRole} script handed this on (exit ${e.scriptExit}); this run is the next role in line.`,
        e.lastWords.trim() ? `What it printed last:\n${e.lastWords.trim().slice(-1500)}` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    });
    if (!after) endWorker(c.db, id, epoch, "done");
    return;
  }
  // A script that failed or was refused: back to the queue for the next role its stage would run (a script doesn't run
  // again until the work moves, src/tasks/stage-roles.ts), with what it printed. Not the ticket's fault, so no attempt is spent.
  if (e.script && !e.stopped && e.code !== 0) {
    const role = scriptRole;
    event(c.db, `agent:worker-${id}`, "script_failed", id, {
      epoch,
      role,
      why: e.why.slice(0, 1000),
      printed: e.lastWords.trim().slice(-1500),
    });
    const after = finish(c, `agent:worker-${id}`, id, epoch, "todo", {
      error: `the ${role} script failed: ${e.why}`,
      agentDown: true,
      handoff: [
        `The ${role} script ran first and didn't finish the job (${e.why}); this run is the next role in line.`,
        e.lastWords.trim() ? `What it printed last:\n${e.lastWords.trim().slice(-1500)}` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    });
    if (!after) endWorker(c.db, id, epoch, "failed");
    return;
  }
  const after = e.stopped
    ? finish(c, `agent:worker-${id}`, id, epoch, "todo", {
        error: `stopped for repeating itself: ${e.stopped}`,
        handoff: [
          `The last run was stopped because ${e.stopped}, after one warning. Don't repeat it: start from what it learned and change approach (or hand back with --outcome propose if the brief is the problem).`,
          `Its last steps:\n${e.steps.map((s) => `- ${s}`).join("\n")}`,
          e.lastWords.trim() ? `What it last said:\n${e.lastWords.trim().slice(-1200)}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      })
    : handBackExit(c, id, epoch, {
        code: e.code,
        why: e.why,
        quick: e.quick,
        lastWords: e.lastWords,
        ...(unapplied ? { unapplied } : {}),
      });
  if (!after) endWorker(c.db, id, epoch, "done");
}

/** Runs the gate on a worker's code and hands the ticket on: to the person (passed), back as a round (blocking
 * findings), or parked behind a step-back. Returns false when there was nothing to do (the agent never got there). */
function runGate(c: WorkerCtx, id: string, epoch: number, cwd: string, handoff: string, beat: (ms?: number) => void, log: Logger): boolean {
  const t = getTicket(c.db, id);
  const repo = t?.repo ? findRepo(c.db, t.repo) : null;
  if (!t || !repo || t.status !== "in_progress" || t.claim_epoch !== epoch) return false;
  // The gate runs synchronously, so the worker's heartbeat timer can't fire while it does: promise the lease past each
  // step before it starts (the reviewers, then each verification), however many findings there are.
  const margin = 5 * 60_000;
  beat(2 * REVIEW_TIMEOUT_MS + margin);
  const real = gateReviewers.make(c, t);
  const reviewers: Reviewers = {
    // the first two models in the code-reviewer's routes that can run
    review: (o) => {
      beat(2 * REVIEW_TIMEOUT_MS + margin);
      return real.review(o);
    },
    verify: (o) => {
      beat(VERIFY_TIMEOUT_MS + margin);
      return real.verify(o);
    },
  };
  // Code checks first, before any model reads the change (src/conductor/small.ts): the commits are on the ticket's
  // branch, and a planned change stays inside its plan. A miss goes straight back; a small model's second miss, or
  // one blocked review below, moves the ticket to a frontier model, as does other work that moves up (MOVE_UP) on its
  // second failure.
  const ran = routeOfRun(c.db, id, epoch);
  const small = ran ? isSmall(c.cfg, ran) : false;
  const up = ran ? movesUp(c, id, ran) : false;
  const problems = checkChange(cwd, t, workBase(cwd, repo, t), specOf(c.db, id));
  if (problems.length) {
    event(c.db, "radar", "check_failed", id, { epoch, problems });
    const misses = eventCount(c.db, "check_failed", id);
    // The rule is asked on every miss, whether or not this ticket can move up, so its observers see each decision.
    const moveUp = decide(c.db, "checks", id, { misses }) === "move-up";
    const moved = up && ran && moveUp ? escalate(c.db, id, ran, `its change failed Radar's checks ${misses} times`, { small }) : "";
    process.stdout.write(
      `\x1b[33m! the change failed Radar's checks: back to the worker\x1b[0m\n${problems.map((p) => `  - ${p}`).join("\n")}\n`,
    );
    finish(c, `agent:worker-${id}`, id, epoch, "todo", {
      handoff: [
        handoff,
        `## Not reviewed: the change failed Radar's checks\n${problems.map((p) => `- ${p}`).join("\n")}\nFix these and hand back; nothing was sent to a reviewer.`,
        moved,
      ]
        .filter(Boolean)
        .join("\n\n"),
      handedBack: true,
    });
    return true;
  }
  process.stdout.write("\n\x1b[1mReviewing the change\x1b[0m (two models from the code-reviewer's list; every finding verified)…\n");
  let r: GateResult;
  try {
    r = gate(c, t, repo, cwd, reviewers);
  } catch (e) {
    log.error("gate.failed", `the review couldn't run: ${(e as Error).message}`);
    finish(c, `agent:worker-${id}`, id, epoch, "review", {
      handoff: `${handoff}\n\n## Review: couldn't run (${(e as Error).message.slice(0, 200)}); check the change yourself`,
    });
    return true;
  } finally {
    beat();
  }
  log.info(
    "gate.result",
    `${r.status}${"blocking" in r ? `: ${r.blocking.length} blocking` : ""}${"advisory" in r ? `, ${r.advisory.length} advisory` : ""}`,
  );
  process.stdout.write(
    `${r.status === "pass" ? "\x1b[32m✓ passed\x1b[0m" : r.status === "blocked" ? `\x1b[33m! ${r.blocking.length} blocking: back for round ${r.round}\x1b[0m` : r.status === "stepback" ? "\x1b[31m■ not converging: stepping back\x1b[0m" : r.status === "secret" ? "\x1b[31m✗ a secret in the change: nothing was sent\x1b[0m" : r.status === "unreviewed" ? `\x1b[31m✗ not reviewed: ${r.why}\x1b[0m` : `· ${r.why}`}\n`,
  );
  const actor = `agent:worker-${id}`;
  if (r.status === "pass") {
    // The push runs the repo's pre-push hook (type-checks, tests): promise the lease past its timeout first.
    beat(PUSH_TIMEOUT_MS + 5 * 60_000);
    const opened = openAfterGate(c, t, repo, cwd, log);
    beat();
    if (!opened.url && opened.why && hookRound(c, id, epoch, `${handoff}\n\n${passNote(r)}`, opened.why, repo.name)) return true;
    if (opened.url)
      finish(c, actor, id, epoch, "done", {
        handoff: `${handoff}\n\n${passNote(r)}\n\nOpened ${opened.url}${opened.below.length ? ` (on the PRs below it: ${opened.below.join(", ")})` : ""}; Radar follows it from here.`,
      });
    else {
      // Local work that passed is the lead's to land unless the repo or stream says the person's (land_by): nothing in
      // it needs the person, and its trunk's PR is what they review. A ticket someone assigned by hand stays theirs.
      const by = opened.local && !t.assignee ? landedBy(c.db, repo, t) : null;
      const lead = by?.by === "lead" ? by.from : null;
      const after = finish(c, actor, id, epoch, "review", {
        handoff: `${handoff}\n\n${passNote(r)}${opened.why ? `\n\n${opened.why.startsWith("none:") ? `No PR: ${opened.why.slice(6)}` : `The PR didn't open: ${opened.why}`}` : ""}`,
      });
      if (after && lead) landPassed(c, id, repo, lead);
    }
  } else if (r.status === "skipped") finish(c, actor, id, epoch, "review", { handoff });
  else if (r.status === "unreviewed")
    finish(c, actor, id, epoch, "review", {
      handoff: `${handoff}\n\n## Not reviewed: ${r.why}\nNothing was pushed or landed. Once a code-reviewer can run, \`radar status ${id} todo\` hands it back through review again; or check the change yourself.`,
    });
  else if (r.status === "blocked") {
    // One blocked review is a small model's last: the round goes to a frontier model (src/conductor/small.ts). Other
    // work that moves up does on its second failure, checks and blocked reviews counted together.
    const failures = eventCount(c.db, "check_failed", id) + r.round;
    const moveUp = decide(c.db, "checks", id, { misses: failures }) === "move-up";
    const moved =
      ran && (small || (up && moveUp)) ? escalate(c.db, id, ran, `its change was blocked in review (round ${r.round})`, { small }) : "";
    finish(c, actor, id, epoch, "todo", { handoff: [handoff, roundBrief(r, id), moved].filter(Boolean).join("\n\n"), handedBack: true });
  } else if (r.status === "secret")
    finish(c, actor, id, epoch, "todo", {
      handoff: `${handoff}\n\n## Review stopped: the secret scan found ${r.hits.join(", ")} in the change. Nothing was sent to any model. Remove it from the commits (rewrite them; don't just delete it in a new commit) and hand back again.`,
      handedBack: true,
    });
  else {
    finish(c, actor, id, epoch, "todo", {
      handoff: `${handoff}\n\n## Not converging: ${r.why}. Stepping back in ${r.ticket}.`,
      handedBack: true,
    });
    setStatus(c.db, "radar", id, "backlog", { reason: `waiting on the step-back ${r.ticket}` });
  }
  return true;
}

/** Rebase rounds a ticket gets when its passed work doesn't apply on its trunk, before the lead takes it. */
export const LAND_ROUNDS = LOOP_DEFAULTS.land.rounds;

/** Local work that passed review, where land_by is the lead's: Radar lands it on its trunk at once, and fast-forwards
 *  the remote's trunk when the repo's trunk_push allows. Work that doesn't apply goes back to its worker to rebase,
 *  twice; anything else that stops it is the lead's. Dependents start once it's done, so a stack lands in order. */
export function landPassed(c: WorkerCtx, id: string, repo: Repo, from: string): void {
  const log = c.log.with({ task: id });
  const toLead = (why: string) => {
    patchTicket(
      c.db,
      "radar",
      id,
      { assignee: "lead", handoff: appendNote(c, id, `Radar couldn't land it: ${why}. The lead lands it (land_by lead, from ${from}).`) },
      { reason: `passed review and lands locally; ${why}` },
    );
    event(c.db, "radar", "land_failed", id, { why: why.slice(0, 1000) });
  };
  let landed: Landed;
  try {
    landed = landTicket(c.db, "radar", id);
  } catch (e) {
    const why = (e as Error).message;
    const rounds = eventCount(c.db, "land_conflict", id);
    if (e instanceof LandError && /doesn't apply cleanly/.test(why) && decide(c.db, "land", id, { rounds }) === "rebase-round") {
      const onto = getTicket(c.db, id)?.base ?? repo.base;
      event(c.db, "radar", "land_conflict", id, { onto, why: why.slice(0, 1000), round: rounds + 1 });
      patchTicket(
        c.db,
        "radar",
        id,
        {
          status: "todo",
          handoff: appendNote(
            c,
            id,
            `## Rebase onto ${onto}\nYour change passed review but doesn't apply on ${onto}: ${why} Rebase your branch onto ${onto} (git rebase ${onto}), resolve the conflicts keeping both sides' intent, check the tests, and hand back. It's reviewed again, then lands by itself.`,
          ),
        },
        { reason: `passed review but conflicts with ${onto}: a rebase round` },
      );
      log.info("land.conflict", `doesn't apply on ${onto}: back for a rebase (round ${rounds + 1})`);
    } else toLead(why);
    return;
  }
  log.info("land.landed", `landed on ${landed.onto}: ${landed.commits.length} commit(s), now ${landed.to.slice(0, 9)}`);
  if (repo.trunk_push === "ask") return;
  try {
    pushFastForward({ ...c, actor: "radar" }, landed.onto, repo.name);
  } catch (e) {
    event(c.db, "radar", "trunk_push_failed", id, { trunk: landed.onto, why: (e as Error).message.slice(0, 1000) });
  }
}
const appendNote = (c: WorkerCtx, id: string, note: string) => [getTicket(c.db, id)?.handoff, note].filter(Boolean).join("\n\n");

/** A repo's checkout steps, from this machine's own records (on a node, the hub's with the node's overrides). */
const getRepoSteps = (db: Db, repo: string) => findRepo(db, repo)?.steps ?? {};

/** What forgePush says when the repo's own pre-push hook stopped a push (src/prs/prs.ts). */
const HOOK_REFUSED = /stopped by the repo's pre-push hook/;

/** The repo's own pre-push hook (its type-checks and tests) refused the push after the review passed: that's the
 *  worker's to fix, like a blocking finding, with everything the hook printed. Twice; the third time it goes to the
 *  person like any PR that didn't open. Returns whether the ticket went back to the worker. */
export function hookRound(c: WorkerCtx, id: string, epoch: number, handoff: string, why: string, repo: string): boolean {
  if (!HOOK_REFUSED.test(why)) return false;
  const actor = `agent:worker-${id}`;
  const before = eventCount(c.db, "push_hook_failed", id);
  event(c.db, actor, "push_hook_failed", id, { epoch, why: why.slice(0, 4000), round: before + 1 });
  if (before >= 2) return false;
  finish(c, actor, id, epoch, "todo", {
    handoff: `${handoff}\n\n## The repo's pre-push hook refused the push (try ${before + 1} of 2)\nThe review passed, but the hook ${repo} runs before every push stopped it. Fix what it reports, commit, and hand back:\n\n${why}`,
    handedBack: true,
  });
  return true;
}

/** Once the review passes, the PR opens (prOpen), from the worker's draft, while the worker still holds the checkout.
 *  A failure leaves the ticket in review for the person, saying why. */
function openAfterGate(
  c: WorkerCtx,
  t: Ticket,
  repo: Repo,
  cwd: string,
  log: Logger,
): { url?: string; below: string[]; why?: string; local?: boolean } {
  const l = landing(c.db, repo, t);
  if (l.land === "local") {
    log.info("pr.skipped", `${t.id} lands locally (${l.from}): no push, no PR; it waits in review for radar land`);
    return {
      below: [],
      local: true,
      why: `none: it lands locally (${l.from}). \`radar land ${t.id}\` puts its commits on ${t.base ?? repo.base}`,
    };
  }
  if (c.cfg.prOpen === "off" || c.cfg.prPowers === "none") return { below: [] };
  // A repo with no git host Radar opens pull requests on (no remote, a plain git server, one whose adapter doesn't
  // follow PRs): its work waits on its branch, quietly. That's a setup, not a failure.
  const host = forgeRepo(repo, c.cfg);
  if (!host || !forgeAdapter(host.kind).follows) {
    log.info("pr.skipped", `${t.id}: ${repo.name}'s remote isn't on a git host Radar opens pull requests on; the branch waits`);
    return {
      below: [],
      why: `none: ${repo.name}'s remote isn't on a git host Radar opens pull requests on (GitHub, or a connected Forgejo or Gitea: radar forge list). Its work is on ${t.branch}`,
    };
  }
  try {
    const actor = `agent:worker-${t.id}`;
    const pc = { db: c.db, home: c.home, log, actor, budget: c.cfg.budget };
    const r = openTicketPr(
      { db: c.db, cfg: c.cfg, gh: forgeFor(c), home: c.home, checkout: (tid, fn) => withCheckout(pc, tid, (s) => fn(s.path)) },
      actor,
      { ticket: t, repo, cwd, draft: c.cfg.prOpen === "draft" },
    );
    log.info(
      "pr.opened",
      `${r.created ? "opened" : "already open:"} ${r.url}${r.below.length ? ` (stacked on ${r.below.join(", ")})` : ""}`,
    );
    process.stdout.write(`\x1b[32m→ ${r.url}\x1b[0m\n`);
    return { url: r.url, below: r.below };
  } catch (e) {
    // Only the pool was full (a PR below it needed a checkout): the conductor opens it from the draft once one frees
    // (retryPrOpenings), as it does for `radar pr create --from-draft`.
    const retry = e instanceof PoolFull ? { draft: c.cfg.prOpen === "draft" } : undefined;
    const why = `${(e as Error).message.slice(0, 4000)}${retry ? ". Radar opens it by itself once a checkout frees" : ""}`;
    log.warn("pr.open_failed", why);
    event(c.db, `agent:worker-${t.id}`, "pr_create_failed", t.id, { why, ...(retry ? { retry } : {}) });
    return { below: [], why };
  }
}

const WEEK = 7 * 86_400_000;

/** How the ticket's work leaves the checkout (src/pool/repos.ts landing), for the worker's instructions. */
export type Lands = { land: "pr" | "local"; from: string; onto: string; pushes: boolean };

export function howTo(
  t: Ticket,
  cwd: string,
  inSlot: boolean,
  attribution: boolean,
  draft: string,
  level: { risk: string; effort: string } = { risk: "standard", effort: "medium" },
  lands: Lands = { land: "pr", from: "default", onto: "the default branch", pushes: true },
  o: { remote?: boolean } = {},
): string {
  const stale = nowMs() - t.created_at > WEEK;
  const landsLocally = lands.land === "local";
  const media = draft.replace(/\.pr\.md$/, ".media");
  return [
    "## How to work",
    `- First, test the brief against the code: is it already done (merged, or open in a PR)? Is each premise it states true at the base? Is this the right approach?${stale ? ` This brief is more than a week old (filed ${local(t.created_at, "date")}): assume parts may be stale and check before building.` : ""} If it's already done, or the brief is wrong, or you see a clearly better way, stop and say so: \`radar done ${t.id} --outcome already-done|propose --handoff "<what you found, the evidence (file:line, commit, PR), and your recommendation>"\`. That's a good outcome, not a failure; the lead checks it against the code.`,
    "- Never edit a test or an acceptance criterion to make your change pass. If one is wrong, that's a `propose`.",
    "- A bug starts with a failing test that reproduces it. Fix the class, not just the instance: search for every case of the same mistake.",
    ...(inSlot
      ? [
          landsLocally
            ? `- This work lands locally: it is never pushed and opens no pull request (${lands.from} says land: local). Once the review passes it waits in review, and \`radar land ${t.id}\` puts your commits on ${lands.onto}. So: no \`git push\`, no \`gh pr create\`, no \`radar pr create\`, and no PR draft. Write commit messages that stand on their own; they're what lands.`
            : `- Before the code, write the pull request you'd open at ${draft}: first line \`# <title>\`, then the body, following "How this repo's pull requests are written" below. Keep it true as the work changes; it's what the person reviews and what gets published. Notes for the person about your process go in your handoff, never in it.`,
          ...(landsLocally
            ? []
            : [
                o.remote
                  ? "- A change people see (a page, a component, a command's output): describe it in the draft in words. On a worker machine, screenshots don't travel with the hand-back yet, so link none."
                  : `- A change people see (a page, a component, a command's output): show it, don't only describe it. Capture before and after screenshots (PNG, JPEG, GIF or WebP) or a short recording (MP4, WebM or MOV; on GitHub only a GIF plays inline, a video shows as a link) into ${media}/, outside the repo, and put them in the draft as ordinary markdown: \`![After: the empty state](${media}/after.png)\`. When the PR opens, Radar checks each file and uploads it to the repo's ${MEDIA_BRANCH} branch, and rewrites the link; \`radar pr comment|reply|edit\` do the same later. Never commit them to your branch, and never name a screenshot that isn't there.`,
              ]),
          `- This ticket is ${level.risk} risk, effort ${level.effort}. Review your own diff once, at that level (the code-review skill at ${level.effort}), fix what's real, and stop: one self-review, not a series.`,
          `- Before handing back: every change committed (conventional messages, no stray files), the repo's checks for what you changed green${landsLocally ? "" : ", and the draft matching the commits"}.`,
          "- When you hand back code, Radar reviews it before the person sees it (two reviewers, every finding verified). Verified correctness or security findings come back to you as a round; the rest is advisory.",
        ]
      : []),
    inSlot
      ? `- You're in a reusable checkout at ${cwd}, on branch ${t.branch}${landsLocally ? `, cut from ${lands.onto}` : ""}. Commit to this branch. No other worktrees or clones; leave node_modules and build caches alone (the next ticket reuses them)${landsLocally ? "; nothing is pushed" : lands.pushes ? "; Radar pushes on hand-back" : ""}.`
      : `- Work from ${cwd}.`,
    ...(inSlot
      ? [
          `- Containers (a database, a service): start them with \`docker compose\`, which runs as this checkout's own project ($COMPOSE_PROJECT_NAME); take host ports from $RADAR_PORT_BASE up (20 are yours). They're reused by the next ticket here and taken down, with their volumes, when the checkout is released. Avoid \`docker run\`; when you must, name the container after this ticket (\`${t.id}-db\`) so Radar removes it, and never tag images or start anything that should outlive the ticket.`,
        ]
      : []),
    ...(attribution ? [] : ['- Commits and PRs carry no AI attribution: no Co-Authored-By or "Generated with" lines.']),
    "- Radar's ids (this ticket's, `ask-…`, `f-…`) stay inside Radar: never in a commit message, the PR's title or body, or a reply on the forge. Radar refuses to push or send them. Refer to the team's issue, or to another PR by its number.",
    "- People watch your tab to follow your work. Before each step or group of steps, say in a sentence what you're about to do and why; say so when something surprises you or changes your plan. Give every shell command a short description of its purpose.",
    ...(inSlot && !landsLocally
      ? [
          o.remote
            ? "- Your PR opens itself once the review passes, from your draft. You're on a worker machine: there's no opening it sooner, and never `gh pr create` or `git push`; Radar carries your branch back when you hand back."
            : "- Your PR opens itself once the review passes, from your draft, onto the default branch or the branch you're stacked on (whose own PR opens first if it isn't up yet). To open it sooner, e.g. as a draft for early eyes: `radar pr create --from-draft [--draft]` (never `gh pr create` or `git push`). Updating it later: new commits on top go with `radar pr push-fast-forward`; after a rebase onto the base (never merge the base in), `radar pr push-rebased`, which force-pushes with a lease.",
        ]
      : []),
    ...(inSlot
      ? [
          "- Installing or adding packages: `radar deps -- pnpm add <pkg>` (or npm, yarn, bun). Radar supplies the private registries' credentials for that one command; plain installs may fail on private packages.",
        ]
      : []),
    `- Record what you learn: radar note ${t.id} "…"`,
    `- Found other work? Propose it: radar new "<title>" --discovered-from ${t.id} --brief "<what, where, and why it matters>" (it's in ${t.repo ?? "no repo"} unless you say --repo R, or --repo none for research). It goes to the lead as a proposal, not onto the queue: the lead runs what moves the product forward. So say why it matters (what breaks, for whom), set --priority honestly (a security hole or data loss is 0-1; polish is 3-4), and don't propose style nits or things the review called optional. Stay on your own ticket either way.`,
    `- Finished: radar done ${t.id} --handoff "<what you did, what's left, what surprised you>"${inSlot ? " (add --outcome narrow if you built less than the brief asked, on purpose, and say why)" : ""}. Run it with your shell tool, as your last step: only running it tells you at once whether Radar took it.`,
    `- Need the person's decision? Don't guess: radar ask "<question>" --why "<why it's theirs>" --option "<choice> | <cost> | <risk>" (one per option) --recommend <n>. Your ticket waits for the answer, so stop once you've asked: end your turn. The next run starts from your branch, with the answer in its handoff.`,
  ].join("\n");
}

/** The top of a worker's tab: what this worker is for, so the steps below make sense without opening anything. */
export function banner(db: Db, t: Ticket, role: string, cwd: string, width = Math.min(process.stdout.columns || 120, 140)): string {
  const pr = prs.find(db, { ticket: t.id });
  const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
  const rule = dim("─".repeat(Math.min(width, 100)));
  const brief = wrap(t.brief.trim(), width, "  ");
  const shown = brief.length > 12 ? [...brief.slice(0, 12), dim(`  … ${brief.length - 12} more lines: radar show ${t.id}`)] : brief;
  return [
    "\x1b[2J\x1b[3J\x1b[H", // start the tab clean: no shell prompt or launch command above the story
    `\x1b[1m${t.id}  ${t.title}\x1b[0m`,
    dim(
      `${role}${t.repo ? ` · ${t.repo}` : ""}${t.branch ? ` · ${t.branch}` : ""} · ${riskOf(db, t).risk} risk, effort ${riskOf(db, t).effort}${t.attempts ? ` · attempt ${t.attempts + 1}` : ""} · ${cwd}`,
    ),
    ...(pr ? [dim(`${pr.key}  ${pr.url}`)] : []),
    rule,
    ...shown,
    ...(t.acceptance.length ? ["", "  \x1b[1mDone when\x1b[0m", ...t.acceptance.map((a) => `   ${a.done ? "✓" : "○"} ${a.text}`)] : []),
    rule,
    "",
  ].join("\n");
}

/** A fresh directory for a run outside any checkout. */
export const scratchDir = () => mkdtempSync(join(tmpdir(), "radar-worker-"));

/** Where the run happens: its checkout (a slot, or none for work outside a repo), and the machine's own database,
 *  where its hook records tool calls and the stuck detector writes. On the hub that's the hub's; on a node, the node's. */
export type RunPlace = {
  slot: Slot | null;
  draftPath: string;
  /** On a worker machine: the run reaches the hub over the network, so it stops itself when it loses it past its lease. */
  remote?: boolean;
  /** Dollars this run may spend before it's stopped (a worker machine's share of its connection's cap), or null. */
  spendLimit?: number | null;
};

/** The run loop: heartbeats, the agent's process and its stream, the stuck detector, and the hand-back through the
 *  API. `c` is the machine the agent runs on; `api` is how it reaches the hub. */
export async function runAgent(
  c: WorkerCtx,
  api: WorkerApi,
  place: RunPlace,
  hooks: { beforeFinish?: () => Promise<void>; check?: () => string | null } = {},
): Promise<number> {
  const id = api.ticket;
  const epoch = api.epoch;
  const log = c.log.with({ task: id });
  let child: ReturnType<typeof spawn> | null = null;
  let stopped: string | null = null; // why Radar stopped the run, if it did
  let stopKind: RunEnd["stopKind"];
  const stopAgent = (why: string, kind: NonNullable<RunEnd["stopKind"]>) => {
    if (stopped) return;
    stopped = why;
    stopKind = kind;
    const name =
      {
        stuck: "worker.stuck_stop",
        spend: "worker.spend_stop",
        requested: "worker.stop_requested",
        taken: "worker.taken_back",
        time: "worker.time_stop",
        idle: "worker.idle_stop",
      }[kind as string] ?? "worker.cut_off";
    log.warn(name, `stopping the run: ${why}`);
    child?.kill("SIGTERM");
  };
  // A stop asked by the lead or the person (`radar done <id>` on a running ticket) is checked every two seconds, so
  // the command that asked can wait for it: the run stops its agent, saves its work and hands the ticket on itself.
  const asked = setInterval(() => {
    if (stopped || !child) return;
    const req = stopRequest(c.db, id, epoch);
    if (req) stopAgent(`${req.by} asked it to stop (the ticket goes to ${req.to})`, "requested");
  }, 2000);
  let lastBeat: Beat = "ok";
  // When a small model's run must end (its StartInfo's timeLimitMs), from when the agent starts.
  let limitAt: number | null = null;
  let limit = 0;
  // Until when the hub holds our claim, as far as we know: renewed by each heartbeat it answers. A worker machine that
  // can't reach the hub past it stops its agent: by then the hub has reaped the claim and may have handed the ticket
  // to another machine, and two runs of one ticket must never overlap.
  let leaseUntil = nowMs() + c.cfg.leaseMs;
  const beat = async (ms?: number) => {
    try {
      lastBeat = await api.heartbeat(ms);
      if (lastBeat === "ok") leaseUntil = nowMs() + (ms ?? c.cfg.leaseMs);
    } catch {}
    return lastBeat;
  };
  const timer = setInterval(() => {
    const stop = lastStuckStop(c.db, id, epoch);
    if (stop && !stopped && child) {
      const p = stop as { kind: string; what: string };
      stopAgent(`${p.kind === "refused" ? "it kept retrying a refused" : "it kept running"} \`${p.what}\``, "stuck");
    }
    if (limitAt !== null && nowMs() > limitAt && child)
      stopAgent(`it ran longer than the ${Math.round(limit / 60_000)} minutes a small model gets`, "time");
    if (place.remote && nowMs() > leaseUntil)
      stopAgent(
        `it couldn't reach the hub for longer than its lease (since ${local(leaseUntil - c.cfg.leaseMs, "time")}), so the hub has given the ticket back`,
        "cut-off",
      );
    const gone = hooks.check?.();
    if (gone) stopAgent(gone, "cut-off");
    void beat().then((b) => {
      // The agent handing the ticket back itself (`radar done`) is success: stop renewing and let it finish its last
      // words. Only a newer claim (the conductor reaped us and someone else took it) means we lost it.
      if (b === "handed-back") {
        clearInterval(timer);
        log.info("worker.handed_back", `the agent handed ${id} back; no more heartbeats needed`);
      } else if (b === "taken-back") {
        // Someone else handed it back while the agent still ran: its checkout is the pool's again, so the agent stops now.
        clearInterval(timer);
        stopAgent(`${id} was handed back by someone else while it ran`, "taken");
      } else if (b === "lost") {
        log.error("worker.fenced", "lost the claim; stopping the agent");
        child?.kill("SIGTERM");
      }
    });
  }, c.cfg.heartbeatMs);

  // What the worker prints goes to the hub in batches, for radar peek and the ticket page.
  let outbox: string[] = [];
  const flush = async () => {
    if (!outbox.length) return;
    const lines = outbox;
    outbox = [];
    await api.output(lines).catch(() => {
      outbox = [...lines, ...outbox].slice(-2000); // try again with the next batch
    });
  };
  // The agent's live context, from its stream (src/usage/live-context.ts): sent every few seconds when it changed.
  // Best effort: nothing here may touch the run.
  const tracker = new LiveTracker();
  const sendLive = () => {
    try {
      const s = tracker.take();
      if (s && api.live) api.live(s).catch(() => {});
    } catch {}
  };
  const shipper = setInterval(() => {
    void flush();
    sendLive();
  }, 1000);

  // The silence watchdog (src/conductor/silence.ts): an agent that prints nothing and makes no tool call for
  // workerIdleMinutes is stopped (a hung tool, a retry loop, a prompt no one will answer), and so is one still running
  // that long after it handed back; a tool call in flight gets workerToolMinutes instead. The run then ends as any
  // stopped run does: its claim handed on, its pane closed by the conductor's sweep.
  let heard = 0; // when the agent last printed anything (0: not started)
  let toolEnds = true; // whether its harness reports each call's result: set once the harness is known
  const idleMs = c.cfg.workerIdleMinutes * 60_000;
  const toolMs = c.cfg.workerToolMinutes * 60_000;
  const watchdog = setInterval(
    () => {
      if ((!idleMs && !toolMs) || stopped || !child || !heard) return;
      const s = silence(c.db, id, epoch, { now: nowMs(), heard, idleMs, toolMs, toolEnds });
      if (!s) return;
      void api.events([{ kind: "worker_idle", payload: { epoch, ...s.payload } }]).catch(() => {});
      stopAgent(s.reason, "idle");
    },
    Math.min(c.cfg.heartbeatMs, 15_000),
  );

  const end: RunEnd = {
    code: 1,
    why: "",
    harnessError: "",
    stopped: null,
    lastWords: "",
    steps: [],
    usage: NO_USAGE,
    model: null,
    ms: 0,
    cwd: place.remote ? null : (place.slot?.path ?? null),
  };
  try {
    const slot = place.slot;
    const cwd = slot?.path ?? c.home.context;
    // The repo's variables for the agent (its database's URL, say), read once its services are up.
    let repoEnv: Record<string, string> = {};
    if (slot) {
      // The install runs synchronously; promise the lease past its timeout first so the reaper leaves us alone.
      await beat(35 * 60_000);
      ensureDeps({ db: c.db, home: c.home, log, actor: `agent:worker-${id}`, budget: c.cfg.budget }, id);
      await beat();
      // Then the repo's own steps: setup, its services, and the health check that gates the agent (src/pool/steps.ts).
      const steps = getRepoSteps(c.db, slot.repo);
      if (steps.setup || steps.up || steps.health) {
        const longest = (["setup", "up", "health"] as const).reduce(
          (n, k) => n + (steps[k] ? (steps[k]?.timeout ?? STEP_TIMEOUT[k]) : 0),
          0,
        );
        await beat(longest * 1000 + 5 * 60_000);
        await prepareCheckout(steps, slot.path, stepEnv(slot.path, slotEnv(slot, id), c.cfg.agentEnvPass), log, (l) => {
          process.stdout.write(`${l}\n`);
          outbox.push(l.replace(/\x1b\[[0-9;]*m/g, ""));
        });
        await beat();
      }
      if (steps.env && Object.keys(steps.env).length)
        repoEnv = resolveEnv(steps.env, slot.path, stepEnv(slot.path, slotEnv(slot, id), c.cfg.agentEnvPass), log);
    }
    const s = await api.start({ cwd, inSlot: Boolean(slot), draftPath: place.draftPath });
    if (stopped) throw new Error(`not starting the agent: ${stopped}`);
    if (s.timeLimitMs) {
      limit = s.timeLimitMs;
      limitAt = nowMs() + limit;
    }
    process.stdout.write(`${s.banner}\n`);
    if (s.script) {
      // A script role: its commands instead of an agent (src/conductor/script.ts), in the environment an agent gets.
      const script = s.script;
      const env = agentRunEnv(
        "custom",
        slot,
        id,
        {
          ...repoEnv,
          ...hookEnv(s.role, id, s.variant),
          RADAR_EPOCH: String(epoch),
          // Where its pull request's draft goes: a script that commits work that opens a PR writes it there.
          RADAR_PR_DRAFT: place.draftPath,
          ...(process.env.RADAR_NODE_URL
            ? { RADAR_NODE_URL: process.env.RADAR_NODE_URL, RADAR_RUN_TOKEN: process.env.RADAR_RUN_TOKEN ?? "" }
            : {}),
        },
        { pass: c.cfg.agentEnvPass },
      );
      log.info("worker.script", `running the ${s.role} script (${script.length} commands) in ${cwd}`);
      setKnown(new Map(Object.entries(s.secrets)));
      let said = "";
      const t0 = nowMs();
      const r = await runScript(
        script.map((x) => x.command),
        {
          cwd,
          env,
          refused: (command) => script.find((x) => x.command === command)?.refused ?? null,
          print: (line) => {
            heard = nowMs();
            const shown = redact(line);
            process.stdout.write(`${shown}\n`);
            outbox.push(shown);
            said = `${said}\n${shown}`.slice(-4000);
          },
          spawned: (p) => {
            child = p;
            heard = nowMs();
          },
          stopped: () => stopped,
        },
      );
      await stopLeftovers(log, id, epoch);
      await flush();
      Object.assign(end, {
        ms: nowMs() - t0,
        code: r.code,
        why: r.why,
        lastWords: said,
        stopped,
        stopKind,
        script: true,
        ...(r.exited ? { scriptExit: r.code } : {}),
      });
      end.steps = stopped ? recentSteps(c.db, id, epoch) : [];
      const { quick, code } = await api.ended(end);
      end.code = code;
      log[end.code === 0 ? "info" : "warn"]("worker.script_exit", `the script ${end.code === 0 ? "ran" : `failed: ${end.why}`}`, {
        ms: end.ms,
      });
      await hooks.beforeFinish?.();
      await api.finish({ ...end, quick });
      return end.code;
    }
    // RADAR_WORKER_COMMAND (a JSON argv; the prompt is appended) bypasses the harness: for tests and unsupported CLIs.
    const override = process.env.RADAR_WORKER_COMMAND ? (JSON.parse(process.env.RADAR_WORKER_COMMAND) as string[]) : null;
    const route = parseRoute(s.route);
    const h = override ? null : harnessByName(c.cfg, route.harness);
    if (h) toolEnds = adapter(h.name).hook.toolEnds;
    // An allowlisted environment, never a copy of ours: no tokens the person's shell exports, and no registry
    // credentials either (an install that needs them goes through `radar deps`, which adds them for that command).
    const env = agentRunEnv(
      h ? adapter(h.name).env : "custom",
      slot,
      id,
      {
        ...repoEnv,
        ...hookEnv(s.role, id, s.variant),
        RADAR_EPOCH: String(epoch),
        ...(h ? s.env : {}),
        ...(process.env.RADAR_NODE_URL
          ? { RADAR_NODE_URL: process.env.RADAR_NODE_URL, RADAR_RUN_TOKEN: process.env.RADAR_RUN_TOKEN ?? "" }
          : {}),
      },
      { pass: c.cfg.agentEnvPass },
    );
    const spec = {
      effort: s.effort,
      label: paneTitle(s.ticket),
      role: s.role,
      system: s.system,
      prompt: s.prompt,
      cwd,
      tools: s.tools,
      tier: s.tier,
      ticket: id,
      model: h ? adapter(h.name).modelArg(route) : null,
      connection: route.connection,
      scratchDir: scratchDir(),
      // MCP servers modules give the role (src/harness/mcp.ts), on this machine only: a worker on another machine
      // reaches Radar through the hub, which a local server's commands don't (it keeps its shell, which does).
      ...(process.env.RADAR_NODE_URL ? {} : { mcp: mcpFor({ db: c.db, cfg: c.cfg, home: c.home, ticket: id, epoch }, s.role) }),
    };
    // Headless (default): the agent runs to completion; its steps print here as they happen; usage is recorded.
    const stream = !override && c.cfg.workerMode === "headless" ? (h as Harness).streamCommand(spec) : null;
    const argv = override ? [...override, s.prompt] : stream ? stream.argv : (h as Harness).interactiveCommand(spec);
    const [cmd, ...args] = argv;
    log.info(
      "worker.agent",
      `starting a ${s.role} on ${h ? s.route : cmd} in ${cwd} (${s.tokens} tokens of starting context, ${s.rules} rules, ${s.level.risk} risk, effort ${s.level.effort}, ${stream ? "headless" : "interactive"})`,
    );
    setKnown(new Map(Object.entries(s.secrets)));
    const leaked = new Set<string>();
    let lastWords = "";
    let harnessError = "";
    const fold = new StreamFold();
    let errTail = "";
    let session: string | null = null;
    const t0 = nowMs();
    const exited = await new Promise<number>((resolve) => {
      child = spawn(cmd as string, args, { cwd, stdio: stream ? ["pipe", "pipe", "pipe"] : "inherit", env });
      heard = nowMs();
      // What the harness says on stderr still shows in the tab, and its tail is kept: it's often the only reason given.
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (d: string) => {
        heard = nowMs();
        process.stderr.write(redact(d));
        errTail = `${errTail}${redact(d)}`.slice(-2000);
      });
      child.on("error", (e) => {
        log.error("worker.agent_error", `couldn't run ${cmd}: ${e.message}`);
        resolve(127);
      });
      child.on("exit", (code, sig) => resolve(code ?? (sig ? 128 : 1)));
      if (stream && child.stdout && child.stdin) {
        child.stdin.end(stream.input ?? "");
        let buf = "";
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (d: string) => {
          heard = nowMs();
          buf += d;
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            nl = buf.indexOf("\n");
            if (!line) continue;
            // A known secret in what the agent saw or did is already in its harness's own transcript, which Radar
            // can't rewrite: say so once per secret, so the person rotates it. What this tab prints is masked.
            for (const name of exposed(line))
              if (!leaked.has(name)) {
                leaked.add(name);
                log.warn("secret.exposed", `${name} appeared in the agent's tool output or commands; rotate it (radar secret set ${name})`);
                void api.events([{ kind: "secret_exposed", payload: { name } }]);
              }
            const ev = fold.add(stream.parse(line));
            if (ev?.context) {
              try {
                tracker.see(ev, fold.model);
              } catch {}
            }
            if (ev?.print) {
              const shown = redact(ev.print);
              process.stdout.write(`${shown}\n`);
              outbox.push(shown);
              lastWords = `${lastWords}\n${shown.replace(/\x1b\[[0-9;]*m|\x1b\][^\x07]*\x07/g, "")}`.slice(-4000);
            }
            // A model call that failed says so; a turn that completes after it clears it (the last turn decides).
            if (ev && "error" in ev) harnessError = fold.error ? redact(fold.error) : "";
            if (ev?.usage) {
              end.usage = fold.usage;
              // On a worker machine, its share of the connection's cap: the hub counts the rest when it hears.
              if (place.spendLimit != null && end.usage.costUsd >= place.spendLimit)
                stopAgent(
                  `it reached its spending limit of $${place.spendLimit.toFixed(2)} (its share of what's left under the connection's cap)`,
                  "spend",
                );
            }
            if (ev?.model) end.model = fold.model;
            if (ev?.session) session = end.session = fold.session;
          }
        });
      }
    });
    await stopLeftovers(log, id, epoch);
    await flush();
    end.ms = nowMs() - t0;
    // The run's requests and tool calls, from the harness's transcript (the usage ledger). Never in the way of the run.
    if (session && h?.ledger)
      try {
        const l = h.ledger(cwd, session);
        if (l) await api.usage({ ...l, harness: l.harness ?? h.name });
      } catch (e) {
        log.warn("usage.ledger", `couldn't record the run's requests: ${(e as Error).message}`);
      }
    end.code = exited;
    end.harnessError = harnessError;
    end.why = (
      harnessError ||
      errTail
        .replace(/\x1b\[[0-9;]*m/g, "")
        .trim()
        .split("\n")
        .slice(-3)
        .join(" | ")
    ).slice(0, 500);
    end.stopped = stopped;
    end.stopKind = stopKind;
    end.lastWords = lastWords;
    end.reply = fold.text;
    end.steps = stopped ? recentSteps(c.db, id, epoch) : [];
    // The hub settles the exit code (a clean exit after a failed model call fails, unless the work was handed back)
    // and whether it died quick: within seconds, having spent nothing, the agent's fault (a limit, an outage, a
    // login), not the ticket's. The conductor holds new starts when these come in a row (conductor.ts).
    const { quick, code } = await api.ended(end);
    end.code = code;
    log[end.code === 0 ? "info" : "warn"](
      "worker.agent_exit",
      `agent exited with ${end.code}${end.code !== 0 && end.why ? `: ${end.why}` : ""}`,
      { ms: end.ms, usd: Number(end.usage.costUsd.toFixed(4)) },
    );
    // The hand-back, on the hub: the review gate if the agent handed code back, else back as the exit says. A worker on
    // a node carries its branch back first.
    await hooks.beforeFinish?.();
    await api.finish({ ...end, quick });
    return end.code;
  } catch (e) {
    if (e instanceof SetupFailed) {
      // The checkout wasn't ready: the hub rules this machine out for the repo for a while, and no attempt is spent.
      log.error("worker.setup_failed", `${e.message}; the agent didn't start:\n${e.output.split("\n").slice(-15).join("\n")}`);
      process.stdout.write(`\x1b[31m✗ ${e.message}: the agent didn't start\x1b[0m\n`);
      await flush();
      await hooks.beforeFinish?.().catch(() => {});
      await api
        .finish({
          ...end,
          code: 1,
          why: e.message,
          stopped: e.message,
          stopKind: "setup",
          setup: { step: e.step, output: e.output },
          cwd: null,
          quick: false,
        })
        .catch(() => {});
      return 1;
    }
    // The worker itself failed (not the agent): back to the queue as a failed attempt, never through the gate.
    await hooks.beforeFinish?.().catch(() => {});
    await api
      .finish({ ...end, code: end.code || 1, why: `worker: ${(e as Error).message}`, stopped: null, cwd: null, quick: false })
      .catch(() => {});
    throw e;
  } finally {
    clearInterval(timer);
    clearInterval(asked);
    clearInterval(shipper);
    clearInterval(watchdog);
  }
}

/** What the run started and left running (a dev server, a watcher, a test browser) stops when its agent or script
 *  does, before the hand-back, so nothing of this run is running while the next one works in the checkout. */
async function stopLeftovers(log: Logger, ticket: string, epoch: number): Promise<void> {
  const left = await stopProcesses(leftBy(ticket, epoch));
  if (left.length)
    log.info(
      "worker.leftovers",
      `stopped ${left.length} process(es) the run left running: ${redact(
        left
          .map((p) => p.command.slice(0, 80))
          .slice(0, 5)
          .join("; "),
      )}`,
      { task: ticket },
    );
}

/** A script role's named exits, or none when the role can't be read now. */
function scriptExits(c: WorkerCtx, role: string): Record<number, string> {
  try {
    return loadRole(c.home, role).exits;
  } catch {
    return {};
  }
}
