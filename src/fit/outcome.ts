// The outcome label (docs/plans/matching.md, "The outcome label"): how a ticket's work went, graded from what the
// event log already holds, each part kept on its own and the whole versioned, so a new label re-grades history
// explicitly. A part not known yet (whether merged work held up for HELD_UP_DAYS) is pending, and the conductor job
// grades it again until it's known.

import { type Db, tx } from "../data/db.ts";
import { nowMs } from "../lib/time.ts";
import { getTicket } from "../tasks/tickets.ts";
import type { PartValue } from "./data/fit-outcomes.ts";
import * as outcomes from "./data/fit-outcomes.ts";
import { claimsOf, eventsOf, fixesOf, prOf, revertsIn, runsOf } from "./data/work.ts";

/** The label's version: every stored outcome keeps it. */
export const LABEL = "outcome-2";
/** What each part takes off the grade when it didn't hold. */
export const WEIGHTS = { done: 0.4, gate: 0.2, rounds: 0.15, stepbacks: 0.1, held_up: 0.15 } as const;
export type Part = keyof typeof WEIGHTS;
/** A grade at or above this is a pass: what learning fits. */
export const PASS_MARK = 0.8;
/** How long merged work must go without a revert or a fix for it to have held up. */
export const HELD_UP_DAYS = 14;
const DAY = 86_400_000;

/** Whether a PR round counts against the work: one the PR could act on (findings were handed to it), not one the lead
 *  or the person queued by hand. A round that waited on a human's re-review or on the merge queue hands over nothing
 *  of the PR's own to fix, so it has no findings and doesn't count; a follower signal that marks a round as waiting
 *  on a human goes here too. */
export const actionableRound = (p: Record<string, unknown>): boolean =>
  !p.hand && Array.isArray(p.items) && p.items.length > 0 && p.waiting !== "human";

/** The gate's verdicts that judged the work (a skipped or unreviewed pass didn't). */
const JUDGED = new Set(["pass", "blocked", "stepback", "secret"]);

export type Graded = Omit<outcomes.OutcomeRow, "graded_at">;

/** Grades `ticket`'s work now, or null when there's nothing to grade (it hasn't ended, or no worker claimed it). */
export function grade(db: Db, ticket: string, now = nowMs()): Graded | null {
  const t = getTicket(db, ticket);
  if (!t || (t.status !== "done" && t.status !== "cancelled")) return null;
  const claims = claimsOf(db, ticket);
  if (!claims) return null;
  const runs = runsOf(db, ticket);
  const evs = eventsOf(db, ticket, ["status", "escalated", "gate", "pr_round", "pr_stepback", "review_stepback", "landed"]);
  const ended = [...evs].reverse().find((e) => e.kind === "status" && (e.p.to === "done" || e.p.to === "cancelled"))?.at ?? t.updated_at;
  const escalated = evs.some((e) => e.kind === "escalated") || t.labels.includes("escalated");
  const pr = prOf(db, ticket);
  const landed = evs.some((e) => e.kind === "landed");
  const code = Boolean(t.repo);
  const facts: Record<string, unknown> = {};

  const parts: Record<Part, PartValue> = { done: null, gate: null, rounds: null, stepbacks: null, held_up: null };
  parts.done = t.status === "done" && !escalated ? 1 : 0;
  if (escalated) facts.escalated = true;

  const verdict = evs.find((e) => e.kind === "gate" && JUDGED.has(String(e.p.status)));
  if (verdict) {
    parts.gate = verdict.p.status === "pass" ? 1 : 0;
    facts.gate = verdict.p.status;
  }

  const rounds = evs.filter((e) => e.kind === "pr_round");
  const actionable = rounds.filter((e) => actionableRound(e.p)).length;
  if (pr || rounds.length) {
    parts.rounds = actionable <= 1 ? 1 : 0;
    facts.rounds = actionable;
    if (rounds.length > actionable) facts.rounds_not_counted = rounds.length - actionable;
  }

  const stepbacks = evs.filter((e) => e.kind === "pr_stepback" || e.kind === "review_stepback").length;
  if (code) {
    parts.stepbacks = stepbacks ? 0 : 1;
    if (stepbacks) facts.stepbacks = stepbacks;
  }

  // Held up: merged (or landed) work that no revert, fix or red base build came after within HELD_UP_DAYS.
  const merged = pr?.state === "MERGED";
  if (t.status === "done" && (merged || landed)) {
    const until = ended + HELD_UP_DAYS * DAY;
    const reverts = pr
      ? revertsIn(db, pr.repo, ended, until).filter((r) => r.title.includes(pr.title) || r.title.includes(`#${pr.number}`))
      : [];
    const fixes = fixesOf(db, ticket, ended, until);
    const red = pr?.base_build ? (JSON.parse(pr.base_build) as { result?: string }).result === "red" : false;
    if (reverts.length) facts.reverted_by = reverts.map((r) => r.key);
    if (fixes.length) facts.fixed_by = fixes.map((f) => f.id);
    if (red) facts.base_build = "red";
    parts.held_up = reverts.length || fixes.length || red ? 0 : now >= until ? 1 : "pending";
    facts.merged = merged ? pr?.key : "landed";
  }

  // Only what went wrong counts, so the same trouble costs the same whichever parts apply: a change the gate sent back
  // once passes with a pull request and without one.
  const all = Object.keys(WEIGHTS) as Part[];
  const lost = all.reduce((s, k) => s + (parts[k] === 0 ? WEIGHTS[k] : 0), 0);
  const g = Math.round(1000 * (1 - lost)) / 1000;
  const minutes = runs.reduce((s, r) => s + (r.ended_at !== null ? r.ended_at - r.started_at : 0), 0) / 60_000;
  return {
    ticket,
    label: LABEL,
    parts,
    facts,
    grade: g,
    pass: g >= PASS_MARK ? 1 : 0,
    pending: all.some((k) => parts[k] === "pending") ? 1 : 0,
    route: runs.find((r) => r.route)?.route ?? null,
    runs: Math.max(claims, runs.length),
    minutes: runs.length ? Math.round(minutes * 10) / 10 : null,
    ended_at: ended,
    seen_at: t.updated_at,
  };
}

/** Grades what's due: tickets that ended since they were last graded, and outcomes still pending. At most `limit` a
 *  pass, oldest first. Returns how many it graded. */
export function gradeDue(db: Db, now = nowMs(), limit = 200): number {
  const due = outcomes.toGrade(db, LABEL, limit);
  let n = 0;
  for (const id of due)
    tx(db, () => {
      const g = grade(db, id, now);
      if (!g) return;
      outcomes.put(db, { ...g, graded_at: now });
      n++;
    });
  return n;
}
