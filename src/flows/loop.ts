// The development loop on the graph (docs/plans/workflow-language.md, "The development loop as a workflow"): the flows
// module's runner of the loop (LOOP_RUNNERS, src/tasks/loop.ts). Every development ticket's loop is a run of its
// development workflow, chosen when it's first claimed (or first taken up) by the person's rules for its stream and
// repo, and kept for the ticket's life.
//
// A ticket gets a run wherever it is when it has none: being worked (the conductor's pass), at a hand-back, or, when
// its PR is open and followed, starting at watching it. Its gated hand-backs are settled by moving its run inside
// the hand-back's own process, where the worker still holds the checkout and its claim; its PR's rounds are queued by
// its run's nodes. Only one process moves a ticket's run at a time (`held_pid`).

import { type Actor, type Db, event } from "../data/db.ts";
import * as prsTable from "../data/tables/prs.ts";
import * as ticketsTable from "../data/tables/tickets.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { walk } from "../lib/workflow-doc.ts";
import { readNodeSources } from "../nodes/types.ts";
import { findRepo, landing } from "../pool/repos.ts";
import { loopPr } from "../prs/prs.ts";
import type { WorkerCtx } from "../tasks/finish.ts";
import { type LoopLimitsAt, type LoopPlace, type LoopRunner, loopChoice } from "../tasks/loop.ts";
import { isGated, STAGE, stageOf } from "../tasks/stages.ts";
import { streamOf } from "../tasks/streams.ts";
import { assignToRun, getTicket, runHeld, setStatus, type Ticket } from "../tasks/tickets.ts";
import * as execs from "./data/wf-execs.ts";
import * as loops from "./data/wf-loops.ts";
import type { RunRow } from "./data/wf-runs.ts";
import * as runs from "./data/wf-runs.ts";
import { shipDevelopment } from "./decisions.ts";
import { DEVELOPMENT, LOOP_NODE, TICKET_READY, WORK } from "./nodes/development.ts";
import { advanceRun, type Ctx, startRun, stopUnder } from "./run.ts";
import { liveVersion } from "./store.ts";

const typeOf = (t: string) => t.replace(/@\d+$/, "");

/** Why `name` can't run a ticket's loop, or null: its live version starts from core/ticket-ready and has a core/work. */
export function notRunnable(db: Db, name: string): string | null {
  const live = liveVersion(db, name);
  if (!live) return `there's no workflow ${name}`;
  const types = walk(live.doc.nodes).map((w) => typeOf(w.node.type));
  if (!types.includes(TICKET_READY)) return `${name} doesn't start from ${TICKET_READY}`;
  if (!types.includes(WORK)) return `${name} has no ${WORK} node to take the ticket's hand-backs`;
  return null;
}

/** A ticket whose loop a workflow runs: one in a repo whose hand-backs go through the gate (a build), or a PR's round. */
const isDevelopment = (t: Ticket) => Boolean(t.repo) && (isGated(stageOf(t)) || stageOf(t) === STAGE.prRound);

const scopeOf = (db: Db, t: Ticket) => ({ stream: streamOf(db, t).stream, repo: t.repo });

/** The workflow a ticket's loop runs, once: the person's rules' choice, or the shipped development workflow when that
 *  one can't run a loop. */
export function pinLoop(db: Db, id: string): loops.LoopRow | null {
  const had = loops.get(db, id);
  if (had) return had;
  const t = getTicket(db, id);
  if (!t || !isDevelopment(t)) return null;
  const choice = loopChoice(db, scopeOf(db, t));
  const row: loops.LoopRow = {
    ticket: id,
    workflow: choice.workflow,
    run: null,
    held_pid: null,
    why: choice.by ? `the rules (${choice.by})` : null,
    at: nowMs(),
  };
  loops.insert(db, row);
  event(db, "radar", "loop_pinned", id, { workflow: choice.workflow, ...(row.why ? { why: row.why } : {}) });
  return row;
}

/** The workflow a ticket's next run starts on: its own, or the shipped development workflow when its own can't run a
 *  loop now (missing, or changed so it has no core/ticket-ready or core/work); null when neither can. */
function runnable(db: Db, row: loops.LoopRow): string | null {
  const bad = notRunnable(db, row.workflow);
  if (!bad) return row.workflow;
  if (row.workflow === DEVELOPMENT || notRunnable(db, DEVELOPMENT)) {
    event(db, "radar", "loop_fallback", row.ticket, { workflow: row.workflow, why: bad });
    return null;
  }
  loops.patch(db, row.ticket, { workflow: DEVELOPMENT, why: `${bad}: the shipped ${DEVELOPMENT} runs it` });
  event(db, "radar", "loop_fallback", row.ticket, { workflow: row.workflow, to: DEVELOPMENT, why: bad });
  return DEVELOPMENT;
}

const ACTIVE = new Set(["todo", "in_progress"]);

const runOf = (db: Db, row: loops.LoopRow | undefined): RunRow | null => (row?.run ? (runs.get(db, row.run) ?? null) : null);

/** Whether the flows module runs this ticket's loop: every development ticket's. */
export function ownsLoop(db: Db, id: string): boolean {
  const t = getTicket(db, id);
  return Boolean(t && isDevelopment(t));
}

/** Runs of an older version of a development workflow that are only watching their PR: moved to the live version
 *  (stopped, and a new run started that goes straight to watching), so a fix to the loop reaches the PRs it follows. */
export function moveWatchers(c: Ctx): void {
  for (const run of runs.running(c.db)) {
    const row = loops.ofRun(c.db, run.id);
    const live = row ? liveVersion(c.db, run.workflow) : null;
    if (!row || !live || run.version >= live.version || heldElsewhere(row)) continue;
    const at = execs.ofRun(c.db, run.id).filter((e) => e.status === "running");
    if (!at.some((e) => typeOf(e.type) === LOOP_NODE.pr) || at.some((e) => ![LOOP_NODE.pr, "core/loop"].includes(typeOf(e.type)))) continue;
    stopUnder(c, "radar", run, `moved to ${run.workflow} v${live.version}: it was only watching its PR`);
    loops.patch(c.db, row.ticket, { run: null });
    const next = ensureLoopRun(c, row.ticket);
    event(c.db, "radar", "loop_moved", row.ticket, { from: run.id, to: next?.id ?? null, workflow: run.workflow, version: live.version });
  }
}

/** The ticket's running development run, started now when it has none (or its last ended or was stopped). A stuck one
 *  stays for the lead (radar flow loop <ticket> restart), unless `restart`: a hand-back must be settled, so the stuck
 *  run is stopped and a new one takes it. */
export function ensureLoopRun(c: Ctx, id: string, o: { restart?: boolean } = {}): RunRow | null {
  const row = loops.get(c.db, id) ?? pinLoop(c.db, id);
  if (!row) return null;
  const had = runOf(c.db, row);
  if (had?.status === "running") return had;
  if (had?.status === "stuck") {
    if (!o.restart) return null;
    stopUnder(c, "radar", had, "stuck when its ticket handed back: a new run takes the hand-back");
  }
  const t = getTicket(c.db, id);
  const name = t ? runnable(c.db, row) : null;
  const live = name ? liveVersion(c.db, name) : null;
  const trigger = live ? Object.entries(live.doc.nodes).find(([, n]) => typeOf(n.type) === TICKET_READY)?.[0] : undefined;
  if (!t || !name || !live || !trigger) return null;
  const repo = t.repo ? findRepo(c.db, t.repo) : null;
  // Its PR, when its work opened one (or it's a PR's own ticket): an open one is followed; a merged or closed one only
  // ends a run of a ticket that isn't queued again.
  const opened = loopPr(c.db, t);
  const pr = opened?.state === "OPEN" || (opened && !ACTIVE.has(t.status));
  // Assigned to its workflow: in the run's hands from here, every later status its nodes' (or the person's).
  if (t.status !== "in_progress") assignToRun(c.db, "radar", id, `the ${name} workflow runs it`);
  readNodeSources(c.home);
  const run = startRun(c, "radar", name, {
    system: true,
    title: t.title,
    brief: `The development loop of ${t.id}.`,
    repo: t.repo,
    stream: streamOf(c.db, t).stream,
    trigger: {
      node: trigger,
      outputs: { ticket: id, lands: repo ? landing(c.db, repo, t).land === "local" : false, pr: Boolean(pr) },
    },
  });
  loops.patch(c.db, id, { run: run.id });
  event(c.db, "radar", "loop_run_started", id, { run: run.id, workflow: name, version: run.version, ...(had ? { after: had.id } : {}) });
  return runs.get(c.db, run.id) ?? run;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Another live process is moving this ticket's run. */
const heldElsewhere = (row: loops.LoopRow) => row.held_pid !== null && row.held_pid !== process.pid && alive(row.held_pid);

/** Settles a gated hand-back by moving the ticket's run inside it. True when the run took the hand-back; false when no
 *  run could (none can start, or it's waiting somewhere that doesn't take one): the hand-back is then held unchecked. */
export function handBackLoop(c: WorkerCtx, place: LoopPlace): boolean {
  if (!ownsLoop(c.db, place.ticket)) return false;
  const row = loops.get(c.db, place.ticket);
  if (row && heldElsewhere(row)) return false;
  const run = ensureLoopRun(c, place.ticket, { restart: true });
  if (!run) return false;
  loops.patch(c.db, place.ticket, { held_pid: process.pid });
  try {
    advanceRun({ db: c.db, home: c.home, wc: c, place }, run);
  } finally {
    loops.patch(c.db, place.ticket, { held_pid: null });
  }
  const took = place.taken !== undefined || place.spent;
  if (took) settle(c, place.ticket);
  return took;
}

/** The params a ticket's running run gives one of the loop's limits: those its node sets. */
export function loopLimits(db: Db, id: string, at: LoopLimitsAt): Record<string, unknown> | null {
  const run = runOf(db, loops.get(db, id));
  if (run?.status !== "running") return null;
  const n = walk(run.doc.nodes).find((w) => typeOf(w.node.type) === LOOP_NODE[at]);
  return n ? ((n.node.params ?? {}) as Record<string, unknown>) : null;
}

/** Each conductor pass, and after each read of the PRs: a development ticket that's queued or running, and the ticket
 *  of a followed PR that's open, get a run when they have none; every run not held by a hand-back moves. */
export function loopPass(c: Ctx): void {
  // A ticket being worked with no run (claimed before, or its run over): one now. A queued ticket gets its run once
  // it's claimed, so one waiting on a blocker starts nothing.
  for (const t of ticketsTable.list(c.db, { status: "in_progress" })) {
    if (!isDevelopment(t)) continue;
    const row = loops.get(c.db, t.id);
    if (row && heldElsewhere(row)) continue;
    const run = runOf(c.db, row);
    if (!run || run.status === "ended" || run.status === "stopped") {
      ensureLoopRun(c, t.id);
      settle(c, t.id);
    }
  }
  // A followed PR whose ticket never had a run (taken up from before, or made for it by the follower): its run starts at
  // watching it. One whose run ended waits for its ticket to be queued again.
  for (const pr of prsTable.list(c.db, { state: "OPEN", shepherd: 1 })) {
    const t = pr.ticket ? getTicket(c.db, pr.ticket) : null;
    if (!t || t.status === "cancelled" || !isDevelopment(t) || loops.get(c.db, t.id)?.run) continue;
    ensureLoopRun(c, t.id);
    settle(c, t.id);
  }
  for (const run of runs.running(c.db)) {
    const row = loops.ofRun(c.db, run.id);
    if (!row || heldElsewhere(row)) continue;
    advanceRun(c, run);
    settle(c, row.ticket);
  }
}

/** After a ticket's run moved: a run that's over (ended, stuck or stopped) leaves no ticket in its hands, so one still
 *  in_progress with no worker goes to review, and the lead hears (`loop_left`). */
function settle(c: Ctx, id: string): void {
  const row = loops.get(c.db, id);
  const run = runOf(c.db, row);
  const t = getTicket(c.db, id);
  if (!row || !run || !t || run.status === "running") return;
  if (!runHeld(t)) return;
  const why = run.status === "ended" ? `ended (${run.ended_by})` : `is ${run.status}${run.why ? `: ${run.why}` : ""}`;
  setStatus(c.db, "radar", id, "review", {
    reason: `its ${run.workflow} run ${run.id} ${why} without saying where the ticket goes`,
    run: run.id,
  });
  event(c.db, "radar", "loop_left", id, { run: run.id, status: "review", why: run.status });
}

/** Starts a ticket's loop again from where the ticket is (`radar flow loop <ticket> restart`): its run, running or
 *  stuck, stops, and a new one starts on its development workflow's live version. */
export function restartLoop(c: Ctx, id: string, actor: Actor = "radar"): RunRow | null {
  const t = getTicket(c.db, id);
  if (!t || !isDevelopment(t)) throw new Error(`${id} isn't a development ticket (a build or a PR's round in a repo)`);
  const row = loops.get(c.db, id) ?? pinLoop(c.db, id);
  if (!row) throw new Error(`${id} isn't a development ticket`);
  if (row.held_pid !== null && row.held_pid !== process.pid && alive(row.held_pid))
    throw new Error(`${id}'s hand-back is being settled right now; try again when it's done`);
  const was = runOf(c.db, row);
  if (was && (was.status === "running" || was.status === "stuck")) stopUnder(c, actor, was, "restarted by hand");
  loops.patch(c.db, id, { run: null });
  const run = ensureLoopRun(c, id);
  if (!run) settle(c, id);
  event(c.db, actor, "loop_restarted", id, { from: was?.id ?? null, to: run?.id ?? null });
  return run;
}

/** The home the loop last ran in: where a development workflow missing when a ticket is claimed is shipped. */
let lastHome: Home | null = null;

/** The runner the flows module adds to LOOP_RUNNERS. */
export function loopRunner(): LoopRunner {
  return {
    id: "flows",
    owns: ownsLoop,
    limits: loopLimits,
    claimed: (db, id) => {
      if (lastHome) shipDevelopment(db, lastHome);
      pinLoop(db, id);
    },
    handBack: (c, place) => {
      lastHome = c.home;
      shipDevelopment(c.db, c.home);
      return handBackLoop(c, place);
    },
    pass(c) {
      lastHome = c.home;
      shipDevelopment(c.db, c.home);
      moveWatchers({ db: c.db, home: c.home });
      loopPass({ db: c.db, home: c.home, ...(c.cfg && c.log ? { wc: c as WorkerCtx } : {}) });
    },
  };
}

/** A development run's ticket, when it is one: what `radar flow run` and the numbers name it by. */
export const ticketOfRun = (db: Db, run: string): string | null => loops.ofRun(db, run)?.ticket ?? null;

/** Development runs aren't moved by the flows job: the loop's pass moves them, minding hand-backs. */
export const isLoopRun = (db: Db, run: RunRow): boolean => loops.ofRun(db, run.id) !== undefined;

/** Every ticket's loop, newest first, with its run's state. */
export function loopRows(db: Db): (loops.LoopRow & { status: string | null })[] {
  return loops
    .all(db)
    .sort((a, b) => b.at - a.at)
    .map((r) => ({ ...r, status: r.run ? (runs.get(db, r.run)?.status ?? null) : null }));
}
