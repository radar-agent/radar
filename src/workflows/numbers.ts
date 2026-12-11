// The flow's numbers (docs/ARCHITECTURE.md, "Stages and workflows"): what each stage did over a window, per role and
// per workflow, and for the stage that makes a ticket's work, what that work cost after it. `radar workflow numbers`
// prints them; the Flow page puts them on the stages.
import type { Db } from "../data/db.ts";
import { type AfterRow, afterRows, type NodeRow, nodeRows } from "./data/numbers.ts";

export type StageNumbers = {
  stage: string;
  role: string;
  workflow: string | null;
  runs: number;
  /** Runs that handed their ticket back, and that failed; the rest neither (a one-shot's, or stopped). */
  back: number;
  failed: number;
  /** Per run: fresh tokens (input + cache writes + output), cache reads, minutes. */
  fresh: number;
  cached: number;
  minutes: number;
  /** For a stage that makes a ticket's work: per ticket, what came after it. */
  after: { tickets: number; fresh: number; rounds: number; stepbacks: number } | null;
};

const per = (n: number, d: number) => (d ? n / d : 0);

/** Each stage × role × workflow since `since`, busiest first; with `workflow`, only runs it chose (by name). */
export function stageNumbers(db: Db, since: number, o: { workflow?: string } = {}): StageNumbers[] {
  const keep = (r: { workflow: string | null }) => !o.workflow || r.workflow?.replace(/@\d+$/, "") === o.workflow;
  const after = new Map<string, AfterRow>(
    afterRows(db, since)
      .filter(keep)
      .map((a) => [`${a.stage}\0${a.role}\0${a.workflow ?? ""}`, a]),
  );
  return nodeRows(db, since)
    .filter(keep)
    .map((r: NodeRow) => {
      const a = after.get(`${r.stage}\0${r.role}\0${r.workflow ?? ""}`);
      return {
        stage: r.stage,
        role: r.role,
        workflow: r.workflow,
        runs: r.runs,
        back: r.back,
        failed: r.failed,
        fresh: per(r.fresh, r.runs),
        cached: per(r.cached, r.runs),
        minutes: per(r.ms, r.runs) / 60_000,
        after: a
          ? { tickets: a.tickets, fresh: per(a.fresh, a.tickets), rounds: per(a.rounds, a.tickets), stepbacks: per(a.stepbacks, a.tickets) }
          : null,
      };
    })
    .sort((x, y) => y.runs - x.runs || x.stage.localeCompare(y.stage));
}

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));

/** One stage's numbers in a line. */
export function numbersLine(n: StageNumbers): string {
  const judged = n.back + n.failed;
  const parts = [
    `${n.runs} run${n.runs === 1 ? "" : "s"}`,
    judged ? `handed back ${n.back}/${judged}` : "",
    `${k(n.fresh)} fresh tokens a run`,
    n.minutes ? `${n.minutes.toFixed(0)} min` : "",
  ].filter(Boolean);
  const after = n.after
    ? `; after it, a ticket took ${k(n.after.fresh)} fresh tokens, ${n.after.rounds.toFixed(1)} PR rounds and ${n.after.stepbacks.toFixed(1)} step-backs`
    : "";
  return `${parts.join(", ")}${after}`;
}
