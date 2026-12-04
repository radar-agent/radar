// The silence watchdog's verdict (docs/ARCHITECTURE.md, "Silence"). A worker's agent that prints nothing and makes no
// tool call for workerIdleMinutes is hung: a retry loop, a prompt no one will answer. But an agent waiting on its own
// tool call (a 25-minute test suite, a build) is silent too, and working. So while a call is in flight (its pre-tool
// hook seen, its post-tool hook not yet) the idle clock doesn't run; the call gets workerToolMinutes instead, from when
// it started. A harness whose adapter can't report results (`hook.toolEnds` false) gets the idle clock alone.
import type { Db } from "../data/db.ts";
import { handbackAt } from "../data/queries/conductor.ts";
import * as toolCalls from "../data/tables/tool-calls.ts";

export type SilenceOpts = {
  now: number;
  /** When the agent last printed anything. */
  heard: number;
  /** workerIdleMinutes and workerToolMinutes, in ms (0: off). */
  idleMs: number;
  toolMs: number;
  /** Whether the harness reports each call's result (its adapter's `hook.toolEnds`). */
  toolEnds: boolean;
};

export type Silence = {
  reason: string;
  payload: { silent_ms: number; handed_back: boolean; tool?: string };
};

const minutes = (ms: number) => Math.round(ms / 60_000);

/** Whether a run should be stopped for silence now, and why; null while it's working or waiting on a call within its cap. */
export function silence(db: Db, ticket: string, epoch: number, o: SilenceOpts): Silence | null {
  const handed = handbackAt(db, ticket, epoch); // only where the hub's database is: on a node, silence decides
  const call = o.toolEnds ? toolCalls.inFlight(db, ticket, epoch) : null;
  if (call) {
    const ms = o.now - call.at;
    if (!o.toolMs || ms <= o.toolMs) return null;
    return {
      reason: `its tool call \`${call.what}\` was still running after ${minutes(ms)} minutes`,
      payload: { silent_ms: o.now - Math.max(o.heard, call.at), handed_back: handed !== undefined, tool: call.what },
    };
  }
  if (!o.idleMs) return null;
  const last = toolCalls.lastAt(db, ticket, epoch) ?? 0;
  const since = handed !== undefined ? Math.max(handed, last) : Math.max(o.heard, last);
  const ms = o.now - since;
  if (ms <= o.idleMs) return null;
  return {
    reason:
      handed !== undefined
        ? `it was still running ${minutes(ms)} minutes after it handed back`
        : `it was silent for ${minutes(ms)} minutes (no output and no tool call)`,
    payload: { silent_ms: ms, handed_back: handed !== undefined },
  };
}
