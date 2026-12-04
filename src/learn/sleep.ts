// The sleep pass: Radar's consolidation, run on a schedule from the conductor's tab (or by hand: `radar sleep`). It
// changes memory only by small, itemised deltas (each recorded with its evidence, so you can see and undo them) and
// never accepts anything on your behalf. Every step but one is code:
//   1. mine     unprocessed edits -> preferences (the consolidator, a small model) -> candidate rules, or evidence on a
//               rule that already says it
//   2. promote  candidates with enough independent evidence -> proposed (they appear in your digest)
//   3. decay    accepted rules unused for 90 days, or overridden more than twice -> flagged for you to retire or keep
//   4. stale    current beliefs resting on one that no longer holds -> flagged (truth maintenance)
//   5. review   notes past their review date -> flagged

import { type Actor, type Db, event } from "../data/db.ts";
import { lastSleepRun, proposedDeltas } from "../data/queries/learn.ts";
import * as deltas from "../data/tables/deltas.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import type { AgentCtx } from "../harness/index.ts";
import { durationMs, nowMs, stamp } from "../lib/time.ts";
import { listNotes, staleBeliefs } from "../memory/notes.ts";
import { listRules, PROMOTE_AT, patchRule, promoteReady } from "../memory/rules.ts";
import { inferPreferences } from "../voices/voices.ts";
import { type Edit, listEdits } from "./edits.ts";

const DAY = durationMs({ days: 1 });
export const DECAY_DAYS = 90;

export type Delta = { op: string; target: string | null; payload: object; evidence?: string[]; status: "applied" | "proposed" };
export type SleepReport = { run: string; mined: number; rulesTouched: string[]; deltas: Delta[]; error?: string };

function record(db: Db, run: string, d: Delta): void {
  deltas.insert(db, {
    run,
    op: d.op,
    target: d.target,
    payload: d.payload as Record<string, unknown>,
    evidence: d.evidence ?? [],
    status: d.status,
    created_at: nowMs(),
  });
}

export function runSleep(c: AgentCtx & { actor?: Actor }, o: { infer?: boolean; now?: number } = {}): SleepReport {
  const now = o.now ?? nowMs();
  const actor = c.actor ?? "radar:sleep";
  const run = `sl-${stamp(now)}`;
  const found: Delta[] = [];
  const add = (d: Delta) => {
    found.push(d);
    return record(c.db, run, d);
  };
  const log = c.log.with({ run });
  log.info("sleep.start", "consolidating memory");
  let mined = 0;
  let rulesTouched: string[] = [];
  let error: string | undefined;

  // 1. Mine edits (the one model step), a scope at a time so each batch's existing rules are relevant.
  if (o.infer !== false) {
    const byScope = new Map<string, Edit[]>();
    for (const e of listEdits(c.db, { unprocessed: true }).reverse()) byScope.set(e.scope, [...(byScope.get(e.scope) ?? []), e]);
    for (const [scope, edits] of byScope) {
      for (let i = 0; i < edits.length; i += 8) {
        const batch = edits.slice(i, i + 8);
        try {
          const before = new Set(listRules(c.db).map((r) => r.id));
          const touched = inferPreferences({ ...c, actor }, batch, "candidate");
          rulesTouched = [...rulesTouched, ...touched];
          mined += batch.length;
          for (const id of touched)
            add({
              op: before.has(id) ? "add_evidence" : "add_rule",
              target: id,
              payload: { scope },
              evidence: batch.map((e) => `edit:${e.id}`),
              status: "applied",
            });
        } catch (e) {
          error = (e as Error).message;
          log.error("sleep.mine_failed", `couldn't mine ${batch.length} edit(s) in ${scope}: ${error}`);
        }
      }
    }
  }

  // 2. Promote candidates with enough independent evidence.
  for (const r of promoteReady(c.db)) {
    patchRule(c.db, actor, r.id, { status: "proposed" });
    add({
      op: "promote",
      target: r.id,
      payload: { from: "candidate", to: "proposed", evidence: r.evidence.length },
      evidence: r.evidence,
      status: "applied",
    });
  }

  // 3. Decay: flag, never retire on its own.
  for (const r of listRules(c.db, { status: ["accepted"] })) {
    const last = r.last_applied ?? r.created_at;
    if (now - last > DECAY_DAYS * DAY && r.source !== "explicit_ruling")
      add({
        op: "flag",
        target: r.id,
        payload: { why: `not applied in ${Math.round((now - last) / DAY)} days`, suggest: "retire" },
        status: "proposed",
      });
    if (r.overridden_count > 2)
      add({
        op: "flag",
        target: r.id,
        payload: { why: `overridden ${r.overridden_count} times`, suggest: "retire or rewrite" },
        status: "proposed",
      });
  }

  // 4. Truth maintenance.
  for (const s of staleBeliefs(c.db))
    add({
      op: "flag",
      target: `belief:${s.belief.id}`,
      payload: { why: `rests on ${s.because.join(", ")}, which no longer holds`, suggest: "re-check or invalidate" },
      status: "proposed",
    });

  // 5. Notes due for review.
  for (const n of listNotes(c.db, { status: "active" }))
    if (n.review_by && n.review_by < now)
      add({ op: "flag", target: `note:${n.id}`, payload: { why: "past its review date", suggest: "review" }, status: "proposed" });

  jobRuns.insert(c.db, { job: "sleep", at: now, status: error ? "partial" : "ok", note: `${mined} edits, ${found.length} deltas` });
  event(c.db, actor, "sleep_pass", null, { run, mined, deltas: found.length, error });
  log.info(
    "sleep.done",
    `mined ${mined} edit(s); ${found.filter((d) => d.status === "applied").length} change(s) applied, ${found.filter((d) => d.status === "proposed").length} flagged for you`,
  );
  return { run, mined, rulesTouched: [...new Set(rulesTouched)], deltas: found, ...(error ? { error } : {}) };
}

/** What needs you: rules waiting for a decision, and everything the sleep pass flagged and you haven't resolved. */
export function digest(db: Db) {
  const proposed = listRules(db, { status: ["proposed"] });
  const nearly = listRules(db, { status: ["candidate"] }).filter((r) => r.evidence.length >= PROMOTE_AT - 1);
  const flags = proposedDeltas(db);
  const lastSleep = lastSleepRun(db);
  return { proposed, nearly, flags: flags.map((f) => ({ ...f, payload: JSON.parse(f.payload) })), lastSleep: lastSleep ?? null };
}

/** Resolves a flag (you looked at it): marks it applied or rejected. */
export function resolveFlag(db: Db, actor: Actor, id: number, accept: boolean): void {
  const changed = deltas.patchWhere(db, { id, status: "proposed" }, { status: accept ? "applied" : "rejected" });
  if (!changed) throw new Error(`no open flag ${id}`);
  event(db, actor, "flag_resolved", null, { delta: id, accepted: accept });
}
