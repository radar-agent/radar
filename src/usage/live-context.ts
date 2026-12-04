// A running agent's live context. The usage ledger is folded from the harness's transcript when a run ends, so until
// then a running agent showed no context at all. The worker already reads its harness's stream as the agent works
// (src/conductor/worker.ts); each model request there says what it was sent: input, cache read and cache write tokens,
// which are exact at the request's start (only output is unreliable mid-stream, so it isn't used). LiveTracker keeps the latest
// of those; the worker sends it at most every few seconds (WorkerApi.live), and the hub keeps one row per running
// ticket in live_context, updated in place, fenced by the run's epoch, and deleted when the run is released
// (tickets.ts release). The fleet and team views read it (src/ui/fleet.ts).
import type { Db } from "../data/db.ts";
import { liveRuns } from "../data/queries/conductor.ts";
import * as liveContext from "../data/tables/live-context.ts";
import * as tickets from "../data/tables/tickets.ts";
import type { StreamEvent } from "../harness/harness.ts";
import { nowMs } from "../lib/time.ts";

/** What a running agent's stream has said so far: its context at the last main-thread request's start, how many
 *  requests it has made, the input tokens they were sent in all, and its model. */
export type LiveSnapshot = { context: number; requests: number; tokens: number; model: string | null; at: number };

/** How often a worker sends its snapshot, at most. */
export const LIVE_EVERY_MS = 5000;

/** Folds a run's stream into its live snapshot, on the machine the agent runs on. Cheap and never throws. */
export class LiveTracker {
  private snap: LiveSnapshot = { context: 0, requests: 0, tokens: 0, model: null, at: 0 };
  private seen = new Set<string>();
  private dirty = false;
  private sentAt = 0;

  /** Takes a parsed stream event; only a main-thread request's `context` counts. */
  see(ev: StreamEvent | null, model: string | null): void {
    const c = ev?.context;
    if (!c || !(c.tokens > 0)) return;
    // A request's blocks can each arrive as an event carrying the same usage: count the request once.
    if (c.id) {
      if (this.seen.has(c.id)) return;
      if (this.seen.size > 5000) this.seen.clear();
      this.seen.add(c.id);
    }
    this.snap = {
      context: Math.round(c.tokens),
      requests: this.snap.requests + 1,
      tokens: this.snap.tokens + Math.round(c.tokens),
      model: model ?? this.snap.model,
      at: nowMs(),
    };
    this.dirty = true;
  }

  /** The snapshot to send now, or null when nothing changed or one went out less than LIVE_EVERY_MS ago. */
  take(now = nowMs()): LiveSnapshot | null {
    if (!this.dirty || now - this.sentAt < LIVE_EVERY_MS) return null;
    this.dirty = false;
    this.sentAt = now;
    return { ...this.snap };
  }
}

const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

/** Stores a running ticket's snapshot in place. A run whose claim has moved on (another epoch, or released) changes
 *  nothing: its row would outlive it. */
export function recordLive(db: Db, ticket: string, epoch: number, s: Partial<LiveSnapshot>, now = nowMs()): boolean {
  const live = tickets.exists(db, { id: ticket, status: "in_progress", claim_epoch: epoch });
  if (!live) return false;
  liveContext.upsert(db, {
    ticket,
    epoch,
    at: now,
    context: int(s.context),
    requests: int(s.requests),
    tokens: int(s.tokens),
    model: typeof s.model === "string" ? s.model.slice(0, 120) : null,
  });
  return true;
}

/** A run was released: its live row goes. */
export function clearLive(db: Db, ticket: string): void {
  liveContext.remove(db, ticket);
}

export type LiveRow = LiveSnapshot & { ticket: string; epoch: number };

/** The live rows of runs still running (a row a crash left behind for an older epoch is ignored). */
export function liveRows(db: Db): Map<string, LiveRow> {
  const rows = liveRuns(db) as LiveRow[];
  return new Map(rows.map((r) => [r.ticket, r]));
}
