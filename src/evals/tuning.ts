// Tuning: Radar asking itself what to change about a role. For a role with enough recent real work, nothing on trial
// and no tuning lately, the hourly job files a ticket for the tuner role (defaults/roles/tuner.md): the role's record
// (what's been tried and how it came out) and its worst recent work, worst first. The tuner reads them and puts one
// change on trial with `radar improve try`, or says nothing is worth trying. What it tries runs like any experiment:
// inside the budget, against the role as written, applied or proposed only if it does better.
import { type Db, event } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { loadRole } from "../roles/roles.ts";
import { createTicket, getTicket } from "../tasks/tickets.ts";
import { budget, isPinned, levelFor } from "./controls.ts";
import { lastTuning } from "./data/events.ts";
import * as experiments from "./data/experiments.ts";
import { reviewIssues, type ScoredRun, scoredRuns, ticketEventCounts } from "./data/runs.ts";
import { EXPERIMENT_DAYS, MIN_JUDGED, TUNER } from "./experiments.ts";
import { historyText } from "./history.ts";
import { failed, HANDED_BACK, roleOf } from "./scorecard.ts";

const DAY = 86_400_000;
/** How long after one tuning of a role the next may be filed. */
export const TUNE_DAYS = 14;
/** The judged runs in the last EXPERIMENT_DAYS a role needs before it's tuned: enough to show a pattern. */
export const TUNE_MIN_JUDGED = 2 * MIN_JUDGED;
/** How many of its worst tickets the tuner's brief lists. */
const WORST = 8;

const judged = (r: ScoredRun) => HANDED_BACK.has(r.outcome ?? "") || failed(r);

/** Files a tuning for each role that's due one; returns the tickets filed. Nothing while the exploration budget is 0,
 *  for a role that's off or pinned, one with an experiment running, one tuned in the last TUNE_DAYS or whose tuning is
 *  still open, or when the tuner role can't load. */
export function tuneRoles(db: Db, home: Home, now = nowMs()): string[] {
  if (budget(db).share <= 0) return [];
  try {
    loadRole(home, TUNER);
  } catch {
    return [];
  }
  const byRole = new Map<string, ScoredRun[]>();
  for (const r of scoredRuns(db, now - EXPERIMENT_DAYS * DAY)) byRole.set(roleOf(r), [...(byRole.get(roleOf(r)) ?? []), r]);
  const filed: string[] = [];
  for (const [role, runs] of byRole) {
    if (role === TUNER || isPinned(db, role) || levelFor(db, role) === 0) continue;
    if (runs.filter(judged).length < TUNE_MIN_JUDGED) continue;
    if (experiments.find(db, { role, status: "running" })) continue;
    const last = lastTuning(db, role);
    if (last) {
      const t = getTicket(db, last.ticket);
      if (now - last.at < TUNE_DAYS * DAY || (t && t.status !== "done" && t.status !== "cancelled")) continue;
    }
    try {
      loadRole(home, role);
    } catch {
      continue;
    }
    filed.push(fileTuning(db, role, runs));
  }
  return filed;
}

/** Each ticket's signs of trouble, worst first: failed runs, then PR rounds, review findings, step-backs and
 *  escalations. */
function worstWork(db: Db, runs: ScoredRun[]): string[] {
  const tickets = [...new Set(runs.map((r) => r.ticket))];
  const signs = ticketEventCounts(db, tickets, ["pr_round", "review_stepback", "escalated"]);
  const issues = reviewIssues(db, tickets);
  const scored = tickets.map((id) => {
    const rs = runs.filter((r) => r.ticket === id);
    const s = signs.get(id) ?? {};
    const fails = rs.filter(failed);
    const score = 3 * fails.length + (s.pr_round ?? 0) + (issues.get(id) ?? 0) + 2 * (s.review_stepback ?? 0) + 2 * (s.escalated ?? 0);
    const what = [
      fails.length
        ? `${fails.length} failed run${fails.length > 1 ? "s" : ""}${fails[0]?.error ? ` ("${fails[0].error.slice(0, 120)}")` : ""}`
        : "",
      s.pr_round ? `${s.pr_round} PR rounds` : "",
      issues.get(id) ? `${issues.get(id)} review findings` : "",
      s.review_stepback ? `${s.review_stepback} step-backs` : "",
      s.escalated ? `escalated ${s.escalated}×` : "",
    ].filter(Boolean);
    return { id, title: rs[0]?.title ?? "", score, what };
  });
  return scored
    .filter((t) => t.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, WORST)
    .map((t) => `- ${t.id} "${t.title.slice(0, 100)}": ${t.what.join(", ")}`);
}

function fileTuning(db: Db, role: string, runs: ScoredRun[]): string {
  const done = runs.filter(judged);
  const back = done.filter((r) => HANDED_BACK.has(r.outcome ?? "")).length;
  const worst = worstWork(db, runs);
  const t = createTicket(db, "radar", {
    title: `Tune the ${role} role`,
    role: TUNER,
    labels: ["tuning", `role:${role}`],
    status: "todo",
    brief: [
      `Find the one change to the ${role} role most likely to make its work better, and put it on trial with radar improve try ${role} … --why "…" (or say why nothing is worth trying now).`,
      "",
      `Its last ${EXPERIMENT_DAYS} days: ${runs.length} runs, ${back} of ${done.length} judged handed back.`,
      "",
      worst.length
        ? `Its worst work, worst first (radar show <id> for each):\n${worst.join("\n")}`
        : "No ticket of its stands out as going badly.",
      "",
      `What's been tried on it:\n${historyText(db, role, 10).join("\n")}`,
    ].join("\n"),
  });
  event(db, "radar", "tuning_filed", t.id, { role, runs: runs.length, judged: done.length, back });
  return t.id;
}
