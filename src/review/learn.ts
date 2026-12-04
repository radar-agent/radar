// Learning from the loop (docs/ARCHITECTURE.md, "The development loop") and the numbers that tune it (the metrics section).
//
//   - A class of mistake the gate confirms on two or more tickets within a month becomes a candidate rule. The person
//     accepts it (it then reaches every code worker) or retires it; rules broken often on purpose are flagged
//     separately (src/memory/departures.ts).
//   - Brief lessons: when recent tickets keep ending "already done" or proposing a change, the lead's briefing says so.
//   - Metrics per role: cost, rounds, repeat findings, resolution rate, the verifier's rejection rate, step-backs,
//     proposals (and how many the lead rejected), restarts. The first weeks are the baseline.
import { type Db, event } from "../data/db.ts";
import {
  classLearned,
  confirmedClassedFindings,
  recentCodeOutcomes,
  roleCost,
  roleEvents,
  roleFindings,
  roleOutcomes,
  roleProposalsRejected,
  roleRestarts,
  roleReviews,
  rolesSince,
  roleTickets,
} from "../data/queries/review.ts";
import { nowMs } from "../lib/time.ts";
import { createRule } from "../memory/rules.ts";

const DAY = 86_400_000;
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Files candidate rules for mistake classes confirmed on 2+ tickets in 30 days, once each. Returns the new rule ids. */
export function learnFromFindings(db: Db, now = nowMs()): string[] {
  const rows = confirmedClassedFindings(db, now - 30 * DAY);
  const by = new Map<string, { label: string; tickets: Set<string>; examples: { id: string; summary: string }[] }>();
  for (const r of rows) {
    const k = norm(r.class);
    if (!k) continue;
    const g = by.get(k) ?? { label: r.class.trim(), tickets: new Set(), examples: [] };
    g.tickets.add(r.ticket);
    if (g.examples.length < 3) g.examples.push({ id: r.id, summary: r.summary });
    by.set(k, g);
  }
  const made: string[] = [];
  for (const [k, g] of by) {
    if (g.tickets.size < 2) continue;
    if (classLearned(db, k)) continue;
    const rule = createRule(db, "radar", {
      statement: `Watch for ${g.label}: the review caught it on ${g.tickets.size} changes this month (e.g. ${g.examples[0]?.summary}). Check for it before handing back.`,
      domain: "code",
      scope: "global",
      strength: "prefer",
      kind: "habit",
      status: "proposed",
      source: "inferred",
      evidence: g.examples.map((e) => `finding:${e.id}`),
    } as never);
    event(db, "radar", "class_learned", null, { class: k, rule: rule.id, tickets: [...g.tickets] });
    made.push(rule.id);
  }
  return made;
}

/** A line for the lead's briefing when recent briefs keep turning out wrong or already done. */
export function briefLesson(db: Db, now = nowMs()): string | null {
  const recent = recentCodeOutcomes(db, now - 14 * DAY);
  const off = recent.filter((r) => r.outcome === "already-done" || r.outcome === "propose").length;
  if (recent.length < 8 || off < 3) return null;
  return `${off} of the last ${recent.length} code tickets came back already done or proposing a change to the brief: check premises before filing (radar search, open PRs, git log on the area) and list them under "What we believe".`;
}

export type RoleMetrics = {
  role: string;
  tickets: number;
  costUsd: number;
  costPerTicket: number;
  reviews: number;
  blockedRounds: number;
  findings: number;
  repeatRate: number | null;
  resolutionRate: number | null;
  verifierRejectRate: number | null;
  stepBacks: number;
  proposals: number;
  proposalsRejected: number;
  alreadyDone: number;
  restarts: number;
};

/** The loop's numbers over the last `days`, per role. */
export function loopMetrics(db: Db, days = 30, now = nowMs()): RoleMetrics[] {
  const since = now - days * DAY;
  const roles = rolesSince(db, since);
  return roles
    .map(({ role }) => {
      const tickets = roleTickets(db, role, since);
      const cost = roleCost(db, role, since);
      const runs = roleReviews(db, role, since);
      const f = roleFindings(db, role, since);
      const ev = (kind: string) => roleEvents(db, kind, role, since);
      const outcome = (o: string) => roleOutcomes(db, o, role, since);
      const rejected = roleProposalsRejected(db, role, since);
      const rate = (a: number, b: number) => (b ? Math.round((a / b) * 100) / 100 : null);
      return {
        role,
        tickets,
        costUsd: Math.round(cost * 100) / 100,
        costPerTicket: tickets ? Math.round((cost / tickets) * 100) / 100 : 0,
        reviews: runs.n ?? 0,
        blockedRounds: runs.blocked ?? 0,
        findings: f.n ?? 0,
        repeatRate: rate(f.repeat ?? 0, f.n ?? 0),
        resolutionRate: rate(f.fixed ?? 0, f.outcomes ?? 0),
        verifierRejectRate: rate(f.rejected ?? 0, f.n ?? 0),
        stepBacks: ev("review_stepback") + ev("pr_stepback"),
        proposals: outcome("propose"),
        proposalsRejected: rejected,
        alreadyDone: outcome("already-done"),
        restarts: roleRestarts(db, role, since),
      };
    })
    .filter((m) => m.tickets || m.reviews || m.costUsd);
}
