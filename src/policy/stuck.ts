// The stuck detector (docs/ARCHITECTURE.md, "The development loop"). Failed agent runs are long runs that repeat themselves:
// the same command with nothing changed, the same refused call, two calls ping-ponging. Every tool call already
// passes through Radar's policy hook, so this sees repetition as it happens, for Claude Code and pi alike. Thresholds
// follow OpenHands' StuckDetector, with an edit counting as progress (a test re-run after a change isn't repetition):
//   - the same call 4 times with no edit in between;
//   - the same call refused twice.
// (Two calls ping-ponging is caught by the first rule: each repeats four times well before six cycles.)
// The first time, the call is refused with a message to change approach. The second time in the same run, Radar
// stops the run (the worker watches for it) and requeues it clean, with a summary of where it got stuck.
import { createHash } from "node:crypto";
import { type Db, event } from "../data/db.ts";
import { stuckCount } from "../data/queries/conductor.ts";
import * as toolCalls from "../data/tables/tool-calls.ts";
import { nowMs } from "../lib/time.ts";
import type { Call } from "./policy.ts";

export type Stuck = { action: "warn" | "stop"; kind: "repeat" | "refused"; what: string; message: string };

/** What a call does, comparable across repeats: whitespace and the checkout's own path don't make two calls differ. */
export function signature(call: Call): { sig: string; what: string; progress: boolean } {
  const cmd =
    call.tool === "bash"
      ? String(call.input.command ?? "")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  const what =
    call.tool === "bash"
      ? cmd.slice(0, 120)
      : `${call.name} ${String(call.input.file_path ?? call.input.path ?? call.input.pattern ?? call.input.url ?? "").slice(0, 100)}`;
  const key = call.tool === "bash" ? `bash:${cmd}` : `${call.name}:${JSON.stringify(call.input)}`;
  // Changing files is progress: after it, re-running the same check isn't repetition.
  const progress =
    call.tool === "edit" ||
    call.tool === "write" ||
    /\bgit\s+(commit|apply|am|cherry-pick|rebase|merge|reset|checkout|switch|stash)\b|\b(sed|perl)\s+-i\b|\bpatch\b/.test(cmd);
  return { sig: createHash("sha1").update(key).digest("hex").slice(0, 16), what, progress };
}

/** Records a call of a ticket's run and says whether the run is stuck. */
export function noteCall(db: Db, ticket: string, epoch: number, call: Call, refused: boolean, now = nowMs()): Stuck | null {
  const s = signature(call);
  // A refused call never runs: it has its answer already (done_at), so the silence watchdog never waits on it.
  toolCalls.insert(db, {
    ticket,
    epoch,
    sig: s.sig,
    what: s.what,
    kind: refused ? "refused" : s.progress ? "progress" : "call",
    at: now,
    done_at: refused ? now : null,
  });
  if (s.progress && !refused) return null;
  // The calls since the last progress (or the last time this fired), newest first.
  const rows = toolCalls.sinceProgress(db, ticket, epoch);
  const same = rows.filter((r) => r.sig === s.sig);
  let kind: Stuck["kind"] | null = null;
  if (refused && same.filter((r) => r.kind === "refused").length >= 2) kind = "refused";
  else if (same.length >= 4) kind = "repeat";
  if (!kind) return null;
  toolCalls.insert(db, { ticket, epoch, sig: s.sig, what: s.what, kind: "reset", at: now, done_at: now });
  // Refused here: this call won't run either.
  if (!refused) toolCalls.settle(db, ticket, epoch, [s.sig], now);
  const before = stuckCount(db, ticket, epoch);
  const action: Stuck["action"] = before >= 1 ? "stop" : "warn";
  const describe =
    kind === "repeat" ? `running \`${s.what}\` again with nothing changed` : `retrying \`${s.what}\`, which the guardrails refused`;
  event(db, `agent:worker-${ticket}`, "stuck", ticket, { epoch, kind, what: s.what, action });
  const message =
    action === "warn"
      ? `You're ${describe}. That's a loop, not progress. Stop and state your hypothesis: what do you expect to learn that you haven't? Then change approach, or hand back with \`radar done ${ticket} --outcome propose --handoff "<what you tried and what you'd do instead>"\`.`
      : `You're ${describe}, after being warned once. Radar is stopping this run and starting it again clean, with a summary of where it got stuck. Hand back now if you can: \`radar done ${ticket} --status todo --handoff "<what you learned, and what to try next>"\`.`;
  return { action, kind, what: s.what, message };
}

/** A call of a ticket's run came back (the post-tool hook): it's no longer in flight. `calls` is what the hook's payload
 *  names, matched to the call by signature. */
export function noteResult(db: Db, ticket: string, epoch: number, calls: Call[], now = nowMs()): void {
  toolCalls.settle(
    db,
    ticket,
    epoch,
    calls.map((c) => signature(c).sig),
    now,
  );
}

/** The run's recent steps, for the summary a clean restart starts from. */
export function recentSteps(db: Db, ticket: string, epoch: number, n = 12): string[] {
  return toolCalls
    .recentSteps(db, ticket, epoch, n)
    .reverse()
    .map((r) => `${r.kind === "refused" ? "(refused) " : ""}${r.what}`);
}
