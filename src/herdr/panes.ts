// The Herdr panes Radar opens, and the sweep that closes them. Every pane is recorded (herdr_panes) by the launcher
// right after Herdr splits it, before anything runs in it, with its identity (workspace, tab, the label Radar gave it,
// Herdr's terminal id when it reports one) and its owner: a worker's run (ticket and epoch), a scheduled job, or a
// worker machine's viewer of one of its runs. So a pane whose command never started, or whose worker died before the
// database heard of it, is still Radar's to close, and nothing else is.
//
// The sweep (each conductor tick; a worker machine's daemon for its viewers) closes a pane only when all hold:
//   - Radar recorded it, and it isn't marked closed;
//   - its owner has ended (the run's row ended or its claim moved on, the job finished, the viewer's run exited) and the
//     grace for how it ended has passed: tabGraceMs after a clean hand-back, failedTabGraceMs after a failure;
//   - it's in the configured workspace, and Herdr still shows that pane id with the identity recorded. Herdr's ids can
//     come back after a restart, so an id that now belongs to another pane is never closed: the recorded one is gone.
// It's marked closed only once Herdr confirms it: the close went through, or the pane (or its workspace) is gone. A
// close that fails keeps the pane open in the table with the error, and is tried again with backoff.

import type { Db } from "../data/db.ts";
import { type OpenPane, openPanes } from "../data/queries/panes.ts";
import * as panes from "../data/tables/herdr-panes.ts";
import * as workers from "../data/tables/workers.ts";
import type { Herdr, PaneInfo } from "./client.ts";

/** Who a pane belongs to: what must end before it may close. */
export type PaneOwner =
  | { kind: "worker"; ticket: string; epoch: number }
  | { kind: "job"; job: string }
  | { kind: "node-viewer"; ticket: string; epoch: number };

/** Outcomes of a run that handed its ticket on cleanly, so its pane closes after the short grace (its handoff tells the
 *  story): done, review, cancelled, backlog, and todo without an error (a round, a step-back, a re-brief). A run that
 *  failed ends `failed` (src/tasks/finish.ts), or as the reaper or a stop says. */
export const CLEAN_OUTCOMES = ["done", "review", "cancelled", "backlog", "todo"] as const;

/** A job that hasn't recorded its end this long after its pane opened has died without saying so. */
export const JOB_MAX_MS = 2 * 3_600_000;

/** How far past its due time an open pane may be before the invariant calls it a leak (retries, a slow tick). */
export const OVERDUE_SLACK_MS = 10 * 60_000;

export type Graces = { tabGraceMs: number; failedTabGraceMs: number };

/** Herdr says this pane (or the thing named) doesn't exist. */
export const isGone = (e: unknown) => /not.?found|unknown|no such/i.test(e instanceof Error ? e.message : String(e));

/** Records a pane Radar just opened; returns its row id. */
export function recordPane(
  db: Db,
  o: { pane: PaneInfo; workspaceId: string; tabId: string | null; label: string | null; owner: PaneOwner; now: number },
): number {
  return panes.insert(db, {
    pane_id: o.pane.pane_id,
    workspace_id: o.pane.workspace_id || o.workspaceId,
    tab_id: o.tabId ?? o.pane.tab_id ?? null,
    terminal_id: o.pane.terminal_id ?? null,
    label: o.label,
    kind: o.owner.kind,
    ticket: "ticket" in o.owner ? o.owner.ticket : null,
    epoch: "epoch" in o.owner ? o.owner.epoch : null,
    job: "job" in o.owner ? o.owner.job : null,
    opened_at: o.now,
  });
}

/** The label Radar gave the pane didn't take (the rename failed): its identity is checked without one. */
export const forgetLabel = (db: Db, id: number) => panes.patch(db, id, { label: null });

/** A worker machine's run ended: its viewer pane may close after the grace. */
export function endViewer(db: Db, ticket: string, epoch: number, now: number): void {
  panes.patchWhere(db, { kind: "node-viewer", ticket, epoch, owner_ended_at: null }, { owner_ended_at: now });
}

/** A worker machine's daemon starting: viewers of runs an earlier daemon left have no run any more (it stopped them). */
export function endOrphanViewers(db: Db, now: number): number {
  return panes.patchWhere(db, { kind: "node-viewer", owner_ended_at: null, closed_at: null }, { owner_ended_at: now });
}

/** When the pane may close: its owner's end plus the grace for how it ended. Null while its owner is live. */
export function dueAt(p: OpenPane, g: Graces, now: number): number | null {
  const after = (ended: number, clean: boolean) => ended + (clean ? g.tabGraceMs : g.failedTabGraceMs);
  if (p.kind === "worker") {
    const live = p.ticket_status === "in_progress" && p.claimed_by !== null && p.claim_epoch === p.epoch && p.run_ended_at === null;
    if (live) return null;
    // No row, or a row nobody ended: the launch failed after the split, or a claim was released without ending its run.
    // Nothing ran there worth reading.
    if (p.run_ended_at === null) return after(p.opened_at, true);
    return after(p.run_ended_at, (CLEAN_OUTCOMES as readonly string[]).includes(p.run_outcome ?? ""));
  }
  if (p.kind === "job") {
    if (p.job_ended_at !== null) return after(p.job_ended_at, p.job_status === "ok");
    return now - p.opened_at > JOB_MAX_MS ? after(p.opened_at + JOB_MAX_MS, false) : null;
  }
  if (p.kind === "node-viewer") return p.owner_ended_at === null ? null : after(p.owner_ended_at, true);
  return after(p.opened_at, false); // an unknown kind: never live forever
}

/** Whether Herdr's pane is the one Radar recorded: same workspace, and the same tab, label and terminal where those
 *  were recorded. */
export function samePane(p: Pick<OpenPane, "workspace_id" | "tab_id" | "label" | "terminal_id">, h: PaneInfo): boolean {
  if (h.workspace_id && h.workspace_id !== p.workspace_id) return false;
  if (p.tab_id !== null && h.tab_id !== p.tab_id) return false;
  if (p.label !== null && (h.label ?? null) !== p.label) return false;
  if (p.terminal_id !== null && (h.terminal_id ?? null) !== p.terminal_id) return false;
  return true;
}

/** Marks a pane closed, and its worker's row with it. */
export function markClosed(db: Db, p: Pick<OpenPane, "id" | "kind" | "ticket" | "epoch">, how: string, now: number): void {
  panes.close(db, p.id, how, now);
  if (p.kind === "worker" && p.ticket !== null && p.epoch !== null)
    workers.patch(db, { ticket: p.ticket, epoch: p.epoch }, { tab_closed: 1 });
}

/** The panes `radar stop` closed with their tabs (or every one, when it stopped Herdr). */
export function markTabsClosed(db: Db, workspaceId: string | null, tabIds: readonly string[], how: string, now: number): number {
  let n = 0;
  for (const p of panes.open(db))
    if (how === "server" || (p.workspace_id === workspaceId && p.tab_id !== null && tabIds.includes(p.tab_id))) {
      markClosed(db, p, how, now);
      n++;
    }
  return n;
}

const backoff = (tries: number) => Math.min(30_000 * 2 ** tries, 30 * 60_000);

export type PaneIO = Pick<Herdr, "workspaces" | "panes" | "closePane">;
export type SweepReport = { closed: number; gone: number; failed: number };
type Log = { debug(event: string, msg: string): void; warn(event: string, msg: string): void };

/** How long a closed pane's row is kept: long enough to answer "what happened to that pane" for a while. */
export const CLOSED_KEEP_MS = 30 * 86_400_000;

/** Closes the recorded panes whose owner ended past its grace (see the top of this file). One look at Herdr, and only
 *  when a pane is due; when Herdr can't be reached, nothing is marked and the next sweep tries again. Rows of panes
 *  closed more than CLOSED_KEEP_MS ago are forgotten first, so the table doesn't grow for ever. */
export async function sweepPanes(db: Db, io: PaneIO, o: Graces & { workspace: string; now: number; log?: Log }): Promise<SweepReport> {
  const r: SweepReport = { closed: 0, gone: 0, failed: 0 };
  const pruned = panes.pruneClosed(db, o.now - CLOSED_KEEP_MS);
  if (pruned) o.log?.debug("herdr.prune", `forgot ${pruned} pane(s) closed more than 30 days ago`);
  const due = openPanes(db).filter((p) => {
    const at = dueAt(p, o, o.now);
    return at !== null && at <= o.now && (p.retry_at ?? 0) <= o.now;
  });
  if (!due.length) return r;
  let live: PaneInfo[];
  let spaces: { workspace_id: string; label: string }[];
  try {
    spaces = await io.workspaces();
    const ws = spaces.find((w) => w.label === o.workspace);
    live = ws ? await io.panes(ws.workspace_id) : [];
  } catch (e) {
    o.log?.debug("herdr.sweep", `Herdr didn't answer; ${due.length} pane(s) wait for the next sweep: ${(e as Error).message}`);
    return r;
  }
  const mine = spaces.find((w) => w.label === o.workspace)?.workspace_id ?? null;
  const what = (p: OpenPane) => `${p.kind} pane ${p.pane_id}${p.ticket ? ` (${p.ticket}#${p.epoch})` : p.job ? ` (${p.job})` : ""}`;
  for (const p of due) {
    if (!spaces.some((w) => w.workspace_id === p.workspace_id)) {
      markClosed(db, p, "gone", o.now); // its workspace is gone (Herdr restarted, or it was closed): so is the pane
      r.gone++;
      continue;
    }
    if (p.workspace_id !== mine) continue; // not in the configured workspace: never Radar's to touch now
    const h = live.find((x) => x.pane_id === p.pane_id);
    if (!h || !samePane(p, h)) {
      // Gone, or its id now belongs to another pane (never closed): the one Radar opened isn't there any more.
      markClosed(db, p, "gone", o.now);
      r.gone++;
      if (h) o.log?.debug("herdr.sweep", `${what(p)}: its id now belongs to another pane; left alone`);
      continue;
    }
    try {
      await io.closePane(p.pane_id);
      markClosed(db, p, "closed", o.now);
      r.closed++;
    } catch (e) {
      if (isGone(e)) {
        markClosed(db, p, "gone", o.now);
        r.gone++;
        continue;
      }
      const why = (e as Error).message.slice(0, 500);
      panes.closeFailed(db, p.id, why, o.now + backoff(p.close_tries));
      r.failed++;
      o.log?.[p.close_tries ? "debug" : "warn"]("herdr.close_failed", `couldn't close ${what(p)}; trying again later: ${why}`);
    }
  }
  return r;
}
