// The development loop on the graph (docs/plans/workflow-language.md, "The development loop as a workflow"): the flows
// module's runner of the loop (LOOP_RUNNERS, src/tasks/loop.ts). When a ticket is first claimed, the person's switch for
// its stream and repo decides who runs its loop, and that stays for the ticket's life: `graph`, a run of its
// development workflow; `shadow`, the code, with the workflow deciding beside it; `code`, the code alone. A ticket
// claimed before (in flight when the switch first said graph) keeps the code, in shadow.
//
// A graph ticket gets one development run whenever it reaches todo without one (the conductor's pass), or at its first
// hand-back. Its gated hand-backs are settled by moving its run inside the hand-back's own process, where the worker
// still holds the checkout and its claim; its PR's rounds are queued by its run's nodes. Only one process moves a
// ticket's run at a time (`held_pid`). Flipping a stream or repo back to code stops its graph runs at their next quiet
// moment, and the code goes on from the ticket's state.

import { type Actor, type Db, event } from "../data/db.ts";
import * as ticketsTable from "../data/tables/tickets.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { walk } from "../lib/workflow-doc.ts";
import { readNodeSources } from "../nodes/types.ts";
import { findRepo, landing } from "../pool/repos.ts";
import { loopPr } from "../prs/prs.ts";
import type { WorkerCtx } from "../tasks/finish.ts";
import { type LoopLimitsAt, type LoopMode, type LoopPlace, type LoopRunner, loopChoice } from "../tasks/loop.ts";
import { isGated, stageOf } from "../tasks/stages.ts";
import { streamOf } from "../tasks/streams.ts";
import { getTicket, type Ticket } from "../tasks/tickets.ts";
import * as execs from "./data/wf-execs.ts";
import * as loops from "./data/wf-loops.ts";
import type { RunRow } from "./data/wf-runs.ts";
import * as runs from "./data/wf-runs.ts";
import { LOOP_NODE, TICKET_READY, WORK } from "./nodes/development.ts";
import { advanceRun, type Ctx, startRun, stopUnder } from "./run.ts";
import { shipDevelopment } from "./shadow.ts";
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

/** A ticket whose loop a workflow can run: one in a repo whose hand-backs go through the gate (a build, or a PR's round). */
const isDevelopment = (t: Ticket) => Boolean(t.repo) && isGated(stageOf(t));

const scopeOf = (db: Db, t: Ticket) => ({ stream: streamOf(db, t).stream, repo: t.repo });

/** Decides, once, who runs a ticket's loop: at its first claim. */
export function pinLoop(db: Db, id: string): loops.LoopRow | null {
  const had = loops.get(db, id);
  if (had) return had;
  const t = getTicket(db, id);
  if (!t || !isDevelopment(t)) return null;
  const choice = loopChoice(db, scopeOf(db, t));
  let mode: LoopMode = choice.mode;
  let why: string | null = choice.by ? `the switch (${choice.by})` : null;
  // Claimed before this claim: its loop began on the code, and keeps it until it's done.
  if (t.claim_epoch > 1) {
    mode = "shadow";
    why = "in flight before its loop ran on the graph: the code finishes it";
  } else if (mode === "graph") {
    const bad = notRunnable(db, choice.workflow);
    if (bad) {
      mode = "shadow";
      why = `${bad}: the code runs it`;
      event(db, "radar", "loop_fallback", id, { workflow: choice.workflow, why: bad });
    }
  }
  const row: loops.LoopRow = { ticket: id, mode, workflow: choice.workflow, run: null, held_pid: null, why, at: nowMs() };
  loops.insert(db, row);
  event(db, "radar", "loop_pinned", id, { mode, workflow: choice.workflow, ...(why ? { why } : {}) });
  return row;
}

const ACTIVE = new Set(["todo", "in_progress"]);

const runOf = (db: Db, row: loops.LoopRow | undefined): RunRow | null => (row?.run ? (runs.get(db, row.run) ?? null) : null);

/** Whether the ticket's loop is its workflow's now: a running run, or none yet while its work is queued or running. A
 *  run stuck, stopped or ended leaves the ticket to the code until it's queued again. */
export function ownsLoop(db: Db, id: string): boolean {
  const row = loops.get(db, id);
  if (row?.mode !== "graph") return false;
  const run = runOf(db, row);
  if (run?.status === "running") return true;
  if (run && run.status !== "ended") return false;
  const t = ticketsTable.get(db, id);
  return Boolean(t && ACTIVE.has(t.status));
}

/** Runs of an older version of a development workflow that are only watching their PR: moved to the live version
 *  (stopped, and a new run started that goes straight to watching), so a fix to the loop reaches the PRs it follows. */
export function moveWatchers(c: Ctx): void {
  for (const run of runs.running(c.db)) {
    const row = loops.ofRun(c.db, run.id);
    const live = row ? liveVersion(c.db, run.workflow) : null;
    if (!row || !live || run.version >= live.version || heldElsewhere(row)) continue;
    const at = execs.ofRun(c.db, run.id).filter((e) => e.status === "running");
    if (!at.some((e) => typeOf(e.type) === LOOP_NODE.pr) || at.some((e) => ![LOOP_NODE.pr, "core/loop"].includes(typeOf(e.type))))
      continue;
    stopUnder(c, "radar", run, `moved to ${run.workflow} v${live.version}: it was only watching its PR`);
    loops.patch(c.db, row.ticket, { run: null });
    const next = ensureLoopRun(c, row.ticket);
    event(c.db, "radar", "loop_moved", row.ticket, { from: run.id, to: next?.id ?? null, workflow: run.workflow, version: live.version });
  }
}

/** The ticket's running development run, started now when it has none. */
export function ensureLoopRun(c: Ctx, id: string): RunRow | null {
  const row = loops.get(c.db, id);
  if (row?.mode !== "graph") return null;
  const had = runOf(c.db, row);
  if (had?.status === "running") return had;
  if (had && had.status !== "ended") return null;
  const t = getTicket(c.db, id);
  if (!t) return null;
  const live = liveVersion(c.db, row.workflow);
  const trigger = live ? Object.entries(live.doc.nodes).find(([, n]) => typeOf(n.type) === TICKET_READY)?.[0] : undefined;
  if (!live || !trigger) return null;
  const repo = t.repo ? findRepo(c.db, t.repo) : null;
  // Its PR, when its work opened one: an open one is followed; a merged or closed one only ends a run of a ticket
  // that isn't queued again.
  const opened = loopPr(c.db, t);
  const pr = opened?.state === "OPEN" || (opened && !ACTIVE.has(t.status));
  readNodeSources(c.home);
  const run = startRun(c, "radar", row.workflow, {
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
  event(c.db, "radar", "loop_run_started", id, { run: run.id, workflow: row.workflow, version: run.version });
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

/** Settles a gated hand-back of a graph ticket by moving its run inside it. True when the run took the hand-back; false
 *  leaves it to the code's steps (no run could take it: a run stuck, or waiting somewhere that doesn't take one). */
export function handBackLoop(c: WorkerCtx, place: LoopPlace): boolean {
  if (!ownsLoop(c.db, place.ticket)) return false;
  const run = ensureLoopRun(c, place.ticket);
  if (!run) return false;
  loops.patch(c.db, place.ticket, { held_pid: process.pid });
  try {
    advanceRun({ db: c.db, home: c.home, wc: c, place }, run);
  } finally {
    loops.patch(c.db, place.ticket, { held_pid: null });
  }
  if (place.taken !== undefined || place.spent) return true;
  event(c.db, "radar", "loop_fallback", place.ticket, {
    run: run.id,
    why: "no node of its run took the hand-back: the code's steps settle it",
  });
  return false;
}

/** The params a graph ticket's running run gives one of the loop's limits: those its node sets. */
export function loopLimits(db: Db, id: string, at: LoopLimitsAt): Record<string, unknown> | null {
  const row = loops.get(db, id);
  const run = row?.mode === "graph" ? runOf(db, row) : null;
  if (run?.status !== "running") return null;
  const n = walk(run.doc.nodes).find((w) => typeOf(w.node.type) === LOOP_NODE[at]);
  return n ? ((n.node.params ?? {}) as Record<string, unknown>) : null;
}

/** Each conductor pass: graph tickets queued again get a run; a stream or repo switched off the graph hands its
 *  tickets back to the code; every run not held by a hand-back moves. */
export function loopPass(c: Ctx): void {
  const rows = new Map(loops.ofMode(c.db, "graph").map((r) => [r.ticket, r]));
  if (!rows.size) return;
  for (const t of [...ticketsTable.list(c.db, { status: "todo" }), ...ticketsTable.list(c.db, { status: "in_progress" })]) {
    const row = rows.get(t.id);
    if (!row || heldElsewhere(row)) continue;
    const run = runOf(c.db, row);
    if (!run || run.status === "ended") ensureLoopRun(c, t.id);
  }
  for (const run of runs.running(c.db)) {
    const row = loops.ofRun(c.db, run.id);
    if (row?.mode !== "graph" || heldElsewhere(row)) continue;
    const t = getTicket(c.db, row.ticket);
    const now = t ? loopChoice(c.db, scopeOf(c.db, t)).mode : "code";
    if (now !== "graph") {
      handToCode(c, row, run, now);
      continue;
    }
    advanceRun(c, run);
  }
}

/** The switch says code (or shadow) now for a graph ticket: its run stops, leaving the ticket as it is, and the code
 *  goes on from there. */
function handToCode(c: Ctx, row: loops.LoopRow, run: RunRow, mode: LoopMode): void {
  stopUnder(c, "radar", run, `the loop's switch is ${mode} for its stream or repo now`);
  loops.patch(c.db, row.ticket, { mode, why: `switched to ${mode} while it ran on the graph` });
  event(c.db, "radar", "loop_switched", row.ticket, { run: run.id, mode });
}

/** Hands a ticket's loop to the code now, whatever the switch says (`radar flow loop <ticket> code`). */
export function setTicketLoop(c: Ctx, id: string, mode: LoopMode, actor: Actor = "radar"): loops.LoopRow {
  const row = loops.get(c.db, id) ?? pinLoop(c.db, id);
  if (!row) throw new Error(`${id} isn't a development ticket (a build or a PR's round in a repo)`);
  if (row.held_pid !== null && row.held_pid !== process.pid && alive(row.held_pid))
    throw new Error(`${id}'s hand-back is being settled right now; try again when it's done`);
  const run = runOf(c.db, row);
  if (mode !== "graph" && run && (run.status === "running" || run.status === "stuck")) handToCode(c, row, run, mode);
  else {
    if (mode === "graph") {
      const bad = notRunnable(c.db, row.workflow);
      if (bad) throw new Error(bad);
    }
    loops.patch(c.db, id, { mode, why: `set by hand to ${mode}` });
    event(c.db, actor, "loop_switched", id, { mode, by: "hand" });
  }
  return loops.get(c.db, id) as loops.LoopRow;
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

/** How a loop's mode reads. */
export const loopWords = (mode: string): string =>
  mode === "graph" ? "the graph" : mode === "shadow" ? "the code, in shadow" : "the code";

/** Every pinned loop, newest first, with its run's state. */
export function loopRows(db: Db): (loops.LoopRow & { status: string | null })[] {
  return loops
    .all(db)
    .sort((a, b) => b.at - a.at)
    .map((r) => ({ ...r, status: r.run ? (runs.get(db, r.run)?.status ?? null) : null }));
}
