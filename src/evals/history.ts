// What's been tried on a role, and what came of it: every experiment on it (a configuration or a version of the role),
// newest first, with what changed, why it was tried, what got better and what got worse, how it ended, and whether the
// change is in effect. What `radar improve history <role>` prints, what the tuner reads before it proposes the next
// change, and the line `radar role show` adds.
import type { Db } from "../data/db.ts";
import { local } from "../lib/time.ts";
import * as experiments from "./data/experiments.ts";
import * as improvements from "./data/improvements.ts";
import { type ArmStats, compare, type Experiment, standings, tradeoffs, tried } from "./experiments.ts";

export type Tried = {
  experiment: Experiment;
  /** What it tried, in a line. */
  what: string;
  /** Both arms' numbers: when it ended, or so far. */
  incumbent: ArmStats;
  challenger: ArmStats;
  /** What got better and worse, in a line. */
  result: string;
  /** The change it led to, and where that stands (applied, proposed, reverted…), if any. */
  change: { id: string; status: string; why: string | null } | null;
};

/** The experiments on a role, newest first: on its configurations or a version of it, and a stage it runs or was tried
 *  on. */
export function roleTried(db: Db, role: string, limit = 50): Tried[] {
  const own = experiments.list(db, { role }, { order: [["started_at", "desc"]], limit });
  const asChallenger = experiments.list(db, { kind: "stage", challenger: role }, { order: [["started_at", "desc"]], limit });
  const all = [...own, ...asChallenger.filter((e) => e.role !== role)].sort((a, b) => b.started_at - a.started_at).slice(0, limit);
  return all.map((e) => {
    const arms = e.result ? (JSON.parse(e.result) as { incumbent: ArmStats; challenger: ArmStats }) : standings(db, e);
    const imp = improvements.find(db, { experiment: e.id });
    return {
      experiment: e,
      what: tried(e),
      ...arms,
      result: tradeoffs(compare(arms.incumbent, arms.challenger)),
      change: imp ? { id: imp.id, status: imp.status, why: imp.why } : null,
    };
  });
}

const judged = (a: ArmStats) => a.back + a.failed;
const armLine = (a: ArmStats) =>
  `handed back ${a.back}/${judged(a)}${a.rounds !== undefined ? `, ${a.rounds.toFixed(1)} PR rounds and ${(a.findings ?? 0).toFixed(1)} review findings a ticket` : ""}, ${Math.round(a.tokens / 1000)}k tokens and ${a.minutes.toFixed(0)} min a run`;

/** The history in lines, for people and agents. */
export function historyText(db: Db, role: string, limit = 20): string[] {
  const all = roleTried(db, role, limit);
  if (!all.length) return [`Nothing tried on ${role} yet.`];
  return all.flatMap((t) => {
    const e = t.experiment;
    return [
      `${e.id}  ${local(e.started_at)}  ${e.status}${e.why ? `: ${e.why}` : ""}`,
      `   tried ${t.what}${e.task_type === "*" || e.kind === "stage" ? "" : ` on its ${e.task_type} work`}`,
      ...(e.hypothesis ? [`   why: ${e.hypothesis}${e.proposed_by ? ` (${e.proposed_by})` : ""}`] : []),
      `   ${e.status === "running" ? "so far" : "result"}: ${t.result}`,
      `   challenger ${armLine(t.challenger)}; against ${armLine(t.incumbent)}`,
      ...(t.change ? [`   → ${t.change.id} ${t.change.status}${t.change.why ? `: ${t.change.why}` : ""}`] : []),
    ];
  });
}

/** A role's record in one line: how many experiments, how they ended, which changes stand. */
export function historyLine(db: Db, role: string): string | null {
  const all = roleTried(db, role, 200);
  if (!all.length) return null;
  const count = (s: string) => all.filter((t) => t.experiment.status === s).length;
  const standing = all.filter((t) => t.change?.status === "applied").map((t) => t.change?.id);
  return `Experiments: ${all.length} (${count("won")} won, ${count("lost")} lost, ${count("running")} running)${standing.length ? `; in effect ${standing.join(", ")}` : ""}   radar improve history ${role}`;
}
