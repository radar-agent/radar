// The online scorecard: production runs folded per role × task type × configuration (docs/plans/evals.md). It reads
// what's recorded (each run's outcome, tokens, cost and time; each ticket's rounds, step-backs and escalations) and
// runs nothing. It's confounded: configurations got different tickets, so its numbers point at what's worth testing,
// they don't prove a configuration better.
import type { Db } from "../data/db.ts";
import { type KindQuestion, taskKind } from "../tasks/kinds.ts";
import { allStages, defaultRole, STAGE, stageOf } from "../tasks/stages.ts";
import { type ScoredRun, scoredRuns, ticketEventCounts } from "./data/runs.ts";

/** A run handed its ticket back (to the person, or as done). */
export const HANDED_BACK = new Set(["done", "review"]);
/** A run failed: it ended so, its lease ran out, or it went back to the queue having spent an attempt. Any other end
 *  (stopped, requeued without cost, cancelled, or ended by something outside its model's work, as a usage limit does)
 *  counts neither way. */
export const failed = (r: Pick<ScoredRun, "outcome" | "error" | "excused">) =>
  !r.excused && (r.outcome === "failed" || r.outcome === "lease_expired" || Boolean(r.error));
/** What happened to a ticket after its work, counted against the configuration that did its first run. */
const TICKET_SIGNS = { rounds: "pr_round", stepBacks: "review_stepback", escalations: "escalated" } as const;

/** Labels that name a kind of a ticket's own work. */
const LABEL_TYPES: [RegExp, string][] = [
  [/^(docs?|documentation)$/i, "docs"],
  [/^tests?$/i, "tests"],
  [/^(bug|fix)$/i, "fix"],
  [/^(feature|feat)$/i, "feature"],
  [/^refactor$/i, "refactor"],
  [/^research$/i, "research"],
];
const TITLE_TYPES: Record<string, string> = { doc: "docs", docs: "docs", test: "tests", tests: "tests", feat: "feature" };

/** The kind of work a run is, which results are kept by because which configuration suits depends on the work: what a
 *  module that knows the ticket's kind says (TASK_KINDS), else the stage when it isn't the ticket's own work (a PR
 *  round, a plan, a step-back; without a stage, the one whose role the run is), else the labels, then a conventional
 *  prefix on the title, then the stage itself (build in a repo, research outside one). */
export function taskType(t: KindQuestion): string {
  const known = taskKind(t);
  if (known) return known;
  const stage = t.stage ?? (t.role ? allStages().find((s) => s.role === t.role)?.id : undefined) ?? stageOf(t);
  if (stage !== STAGE.build && stage !== STAGE.research) return stage;
  for (const l of t.labels) for (const [re, type] of LABEL_TYPES) if (re.test(l)) return type;
  const prefix = /^(fix|docs?|tests?|feat|refactor|chore)\b/i.exec(t.title.trim())?.[1]?.toLowerCase();
  if (prefix) return TITLE_TYPES[prefix] ?? prefix;
  return stage;
}

/** A run as a question about its kind of work. */
export const kindQuestion = (r: Pick<ScoredRun, "ticket" | "title" | "labels" | "repo" | "stage" | "role">): KindQuestion => ({
  id: r.ticket,
  title: r.title,
  labels: r.labels,
  repo: r.repo,
  stage: r.stage,
  role: r.role,
});

export type ScoreRow = {
  role: string;
  type: string;
  route: string;
  runs: number;
  /** Of the runs that either handed their ticket back or failed, the share that handed it back, 0..1; null with none. */
  handedBack: number | null;
  /** Tickets whose first run was on this configuration, and of those how many are done. */
  tickets: number;
  done: number;
  rounds: number;
  stepBacks: number;
  escalations: number;
  /** Per run: median tokens, mean dollars at list price (what it would cost metered: a subscription pays its plan, and
   *  your own server shows 0), median minutes. */
  tokens: number;
  costUsd: number;
  minutes: number;
};

export const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};
function rate(rs: ScoredRun[]): number | null {
  const back = rs.filter((r) => HANDED_BACK.has(r.outcome ?? "")).length;
  const judged = back + rs.filter(failed).length;
  return judged ? back / judged : null;
}
/** A run's role: the one it ran as, else its stage's default. */
export const roleOf = (r: Pick<ScoredRun, "role" | "repo" | "stage">) =>
  r.role ?? defaultRole(r.stage ?? (r.repo ? "build" : "research"), r.repo);

/** The scorecard since `since` (epoch ms), optionally for one role: a row per role × type × configuration, most runs
 *  first within each role. */
export function scorecard(db: Db, since: number, o: { role?: string } = {}): ScoreRow[] {
  const runs = scoredRuns(db, since).filter((r) => !o.role || roleOf(r) === o.role);
  const firstRoute = new Map<string, string>();
  for (const r of runs) if (!firstRoute.has(r.ticket)) firstRoute.set(r.ticket, r.route);
  const signs = ticketEventCounts(db, [...firstRoute.keys()], Object.values(TICKET_SIGNS));
  const groups = new Map<string, ScoredRun[]>();
  for (const r of runs) {
    const key = [roleOf(r), taskType(kindQuestion(r)), r.route].join("\u0000");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const rows: ScoreRow[] = [];
  for (const [key, rs] of groups) {
    const [role, type, route] = key.split("\u0000") as [string, string, string];
    const tickets = [...new Set(rs.map((r) => r.ticket))].filter((t) => firstRoute.get(t) === route);
    const count = (kind: string) => tickets.reduce((n, t) => n + (signs.get(t)?.[kind] ?? 0), 0);
    const status = new Map(rs.map((r) => [r.ticket, r.status]));
    rows.push({
      role,
      type,
      route,
      runs: rs.length,
      handedBack: rate(rs),
      tickets: tickets.length,
      done: tickets.filter((t) => status.get(t) === "done").length,
      rounds: count(TICKET_SIGNS.rounds),
      stepBacks: count(TICKET_SIGNS.stepBacks),
      escalations: count(TICKET_SIGNS.escalations),
      tokens: median(rs.map((r) => r.tokens)),
      costUsd: rs.reduce((n, r) => n + r.cost_usd, 0) / rs.length,
      minutes: median(rs.map((r) => (r.ended_at - r.started_at) / 60_000)),
    });
  }
  return rows.sort((a, b) => a.role.localeCompare(b.role) || a.type.localeCompare(b.type) || b.runs - a.runs);
}

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));

/** The scorecard as text: the caveat first, then a table per role. */
export function scorecardText(rows: ScoreRow[], sinceText: string): string {
  if (!rows.length) return `No finished runs on a recorded configuration since ${sinceText}.`;
  const out = [
    `Scorecard since ${sinceText}, from production runs. Confounded: configurations got different tickets, so these numbers suggest what's worth testing; they don't prove one configuration better.`,
    "Handed back: of the runs that handed their ticket back or failed (stopped and requeued runs count neither way). $ is the tokens at list price: what the work would cost metered; a subscription pays its plan.",
  ];
  const head = ["type", "configuration", "runs", "handed back", "tickets done", "rounds", "step-backs", "tokens/run", "$/run", "min/run"];
  for (const role of [...new Set(rows.map((r) => r.role))]) {
    const body = rows
      .filter((r) => r.role === role)
      .map((r) => [
        r.type,
        r.route,
        String(r.runs),
        r.handedBack === null ? "-" : `${Math.round(r.handedBack * 100)}%`,
        `${r.done}/${r.tickets}`,
        String(r.rounds),
        String(r.stepBacks),
        k(r.tokens),
        r.costUsd ? `$${r.costUsd.toFixed(2)}` : "-",
        r.minutes.toFixed(0),
      ]);
    const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => (b[i] as string).length)));
    const line = (cells: string[]) =>
      cells
        .map((c, i) => (i < 2 ? c.padEnd(width[i] as number) : c.padStart(width[i] as number)))
        .join("  ")
        .trimEnd();
    out.push("", role, `  ${line(head)}`, ...body.map((b) => `  ${line(b)}`));
  }
  return out.join("\n");
}
