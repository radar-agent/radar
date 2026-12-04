// Risk and effort, on every ticket (docs/ARCHITECTURE.md, "The development loop"): depth follows risk, never urgency; high usually does the job; xhigh only
// for a critical change; never max.
//
//   risk    standard | full. Full for a repo marked full (a regulated or validated system) or when the lead says so, and
//           raised at hand-back when the change touches a high-risk path (migrations, auth, validation…). It can be
//           raised, never lowered below the repo's.
//   effort  medium | high | xhigh: how hard the worker's model thinks, and the level of its one self-review. The floor
//           comes from risk (standard: medium, full: high). The lead can raise it; xhigh needs a reason. Nothing
//           below medium ("anything less is false assurance") and never max.
import { type Actor, type Db, event } from "../data/db.ts";
import { repoRisk as repoRiskOf } from "../data/queries/tasks.ts";
import * as tickets from "../data/tables/tickets.ts";
import { getTicket, type Ticket, TicketError } from "./tickets.ts";

export const RISKS = ["standard", "full"] as const;
export type Risk = (typeof RISKS)[number];
export const EFFORTS = ["medium", "high", "xhigh"] as const;
export type Effort = (typeof EFFORTS)[number];

/** Changed paths that make a change full risk wherever it is (globs: * within a segment, ** across). */
export const HIGH_RISK_PATHS = [
  "**/migrations/**",
  "**/migration/**",
  "**/auth/**",
  "**/permissions/**",
  "**/validation/**",
  "**/oq/**",
  "**/iq/**",
  "**/pq/**",
  "**/*.sql",
];

const floorOf = (r: Risk): Effort => (r === "full" ? "high" : "medium");
const rank = (e: Effort) => EFFORTS.indexOf(e);

export const repoRisk = (db: Db, repo: string | null): Risk =>
  repo ? ((repoRiskOf(db, repo) as Risk | undefined) ?? "standard") : "standard";

/** The risk and effort a ticket runs at: what was set, never below what its repo and risk require. */
export function riskOf(db: Db, t: Pick<Ticket, "repo"> & { risk?: string | null; effort?: string | null }): { risk: Risk; effort: Effort } {
  const risk: Risk = t.risk === "full" || repoRisk(db, t.repo) === "full" ? "full" : "standard";
  const set = EFFORTS.includes(t.effort as Effort) ? (t.effort as Effort) : floorOf(risk);
  return { risk, effort: rank(set) < rank(floorOf(risk)) ? floorOf(risk) : set };
}

/** Sets a ticket's risk and effort (the lead, or the person). Lowering below the floor is refused, not ignored. */
export function setRisk(
  db: Db,
  actor: Actor,
  id: string,
  p: { risk?: string; effort?: string; why?: string },
): { risk: Risk; effort: Effort } {
  const t = getTicket(db, id);
  if (!t) throw new TicketError(`no ticket ${id}`);
  if (p.risk !== undefined && !RISKS.includes(p.risk as Risk)) throw new TicketError(`risk is ${RISKS.join(" or ")}`);
  if (p.effort === "max") throw new TicketError("effort is never max: xhigh at most, for a critical change");
  if (p.effort !== undefined && !EFFORTS.includes(p.effort as Effort))
    throw new TicketError(`effort is ${EFFORTS.join(", ")} (nothing below medium)`);
  const risk = (p.risk ?? t.risk ?? null) as Risk | null;
  if (risk === "standard" && repoRisk(db, t.repo) === "full")
    throw new TicketError(`${t.repo} is a full-risk repo: its tickets can't be standard`);
  const floor = floorOf(risk === "full" || repoRisk(db, t.repo) === "full" ? "full" : "standard");
  if (p.effort !== undefined && rank(p.effort as Effort) < rank(floor))
    throw new TicketError(`effort can't go below ${floor} at ${risk ?? "this"} risk`);
  if (p.effort === "xhigh" && !p.why?.trim()) throw new TicketError("xhigh is for a critical change: say why (--why)");
  tickets.setRisk(db, id, p.risk ?? null, p.effort ?? null, p.why?.trim() || null);
  event(db, actor, "risk_set", id, { risk: p.risk, effort: p.effort, why: p.why });
  return riskOf(db, getTicket(db, id) as Ticket);
}

const globRe = (g: string) =>
  new RegExp(
    `^${g
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*\//g, "(?:.*/)?")
      .replace(/\*\*/g, ".*")
      .replace(/\*/g, "[^/]*")}$`,
  );

/** The high-risk paths among a change's files, if any: they make it full risk at hand-back. */
export function riskyPaths(files: string[], patterns: string[] = HIGH_RISK_PATHS): string[] {
  const res = patterns.map(globRe);
  return files.filter((f) => res.some((r) => r.test(f)));
}
