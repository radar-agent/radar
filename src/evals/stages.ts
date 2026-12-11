// Experiments on a stage (kind stage): another role runs some of a stage's work instead of the role that runs it now,
// on the same terms as any experiment (experiments.ts: a coin flip, Thompson sampling, the exploration budget, both
// arms measured the same way). Scoped to a workflow when one is named, so a test on one stream's flow leaves the rest
// alone. A win is an improvement of kind stage keyed on (stage, workflow, the role it replaces): applied, the stage's
// work that would have run as that role runs as the winner, through the role advisor here; reverted, it doesn't.
// Measured on the runs a worker makes (a ticket's stages); a one-shot stage (the gate's reviewers, a module's pass) is
// tried by changing its role in a workflow and reading the numbers by stage.
import { type Db, event, tx } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { chooseRole, type RoleAdvice, type RoleQuestion, unfit } from "../tasks/stage-roles.ts";
import { allStages, stageDef } from "../tasks/stages.ts";
import { budget, ImproveError, isPinned, levelFor } from "./controls.ts";
import { roleAdvisedStarts } from "./data/events.ts";
import * as experiments from "./data/experiments.ts";
import * as improvements from "./data/improvements.ts";
import { type ScoredRun, scoredRuns } from "./data/runs.ts";

type Experiment = experiments.ExperimentRow;

/** What a stage experiment or improvement is about: the stage, and the workflow it's scoped to (null: all work). */
export type StageChange = { stage: string; workflow: string | null };

export const readStage = (json: string | null): StageChange | null => {
  if (!json) return null;
  const c = JSON.parse(json) as Partial<StageChange>;
  return typeof c.stage === "string" ? { stage: c.stage, workflow: c.workflow ?? null } : null;
};

/** The workflow's name from a run's `name@version`. */
const nameOf = (workflow: string | null) => (workflow ? workflow.replace(/@\d+$/, "") : null);

/** Whether a run, or a run about to start, is in a stage change's scope. */
export const inScope = (c: StageChange, r: { stage: string | null; workflow: string | null }) =>
  r.stage === c.stage && (c.workflow === null || nameOf(r.workflow) === c.workflow);

/** The runs a stage experiment measures since `since`: its stage's, in its scope. */
export function stageRuns(db: Db, c: StageChange, since: number): ScoredRun[] {
  return scoredRuns(db, since).filter((r) => inScope(c, r));
}

/** Where a stage is in words: "pr-round" or "pr-round in the billing workflow". */
export const where = (c: StageChange) => `${c.stage}${c.workflow ? ` in the ${c.workflow} workflow` : ""}`;

/** Starts trying `challenger` on some of a stage's work against what runs it now (`against`, else the role the stage
 *  runs for work no workflow scopes). Refused for a stage no worker runs, a role that doesn't fit the stage, the role it
 *  would replace being pinned or off, and an actor who may not try things. */
export function tryStage(
  db: Db,
  home: Home,
  actor: string,
  o: {
    stage: string;
    challenger: string;
    against?: string | null;
    workflow?: string | null;
    hypothesis: string;
    mayTry: (a: string) => boolean;
  },
): Experiment {
  if (!o.mayTry(actor)) throw new ImproveError("trying another role on a stage is the person's, the lead's or the tuner's");
  const s = stageDef(o.stage);
  if (!s)
    throw new ImproveError(
      `no stage ${o.stage} (${allStages()
        .map((x) => x.id)
        .join(", ")})`,
    );
  if (s.runs !== "ticket")
    throw new ImproveError(
      `${o.stage} runs once, not as a worker's run, so a test can't measure it run by run: change its role in a workflow (radar workflow set) and compare with radar usage --by stage`,
    );
  if (!o.hypothesis.trim()) throw new ImproveError('say what it should improve, and why: --why "…"');
  const c: StageChange = { stage: o.stage, workflow: o.workflow ?? null };
  const incumbent = o.against ?? chooseRole({ db, home }, { stage: o.stage, repo: null, stream: null }).role;
  if (incumbent === o.challenger) throw new ImproveError(`${o.challenger} already runs ${where(c)}`);
  if (isPinned(db, incumbent)) throw new ImproveError(`${incumbent} is pinned: Radar doesn't change it (radar improve unpin ${incumbent})`);
  if (levelFor(db, incumbent) === 0)
    throw new ImproveError(`improving ${incumbent} is off (radar improve level propose|apply --role ${incumbent})`);
  const bad = unfit(home, o.stage, o.challenger);
  if (bad) throw new ImproveError(`${o.challenger} can't run ${o.stage}: ${bad}`);
  const now = nowMs();
  return tx(db, () => {
    for (const e of experiments.list(db, { kind: "stage", status: "running", role: incumbent })) {
      const ec = readStage(e.change);
      if (!ec || ec.stage !== c.stage || ec.workflow !== c.workflow) continue;
      const why = `replaced by a test of ${o.challenger}`;
      experiments.patch(db, e.id, { status: "stopped", ended_at: now, why });
      event(db, actor, "experiment_ended", null, { id: e.id, status: "stopped", why, role: e.role, type: e.task_type });
    }
    const id = experiments.newId(db);
    experiments.insert(db, {
      id,
      role: incumbent,
      task_type: o.stage,
      incumbent,
      challenger: o.challenger,
      status: "running",
      started_at: now,
      kind: "stage",
      change: JSON.stringify(c),
      hypothesis: o.hypothesis.trim(),
      proposed_by: actor,
    });
    event(db, actor, "experiment_started", null, {
      id,
      role: incumbent,
      type: o.stage,
      kind: "stage",
      incumbent,
      challenger: o.challenger,
      change: `${o.challenger} instead of ${incumbent} on ${where(c)}`,
      why: o.hypothesis.trim(),
    });
    return experiments.get(db, id) as Experiment;
  });
}

/** The applied stage change for this run, if any: the newest for its stage and role, its workflow's before all work's. */
export function stageInEffect(db: Db, q: { stage: string; role: string; workflow: string | null }) {
  const applied = improvements
    .list(db, { kind: "stage", status: "applied", role: q.role, task_type: q.stage }, { order: [["at", "desc"]] })
    .map((i) => ({ i, c: readStage(i.change) }))
    .filter((x) => x.c && inScope(x.c, q));
  return (applied.find((x) => x.c?.workflow) ?? applied[0])?.i;
}

/** The evals role advisor: while a stage experiment runs on this run's stage and role, its challenger for some of the
 *  work; else the role an applied stage change puts there; else nothing. `takes` decides whether the challenger takes
 *  this ticket (experiments.ts: never twice, a coin flip, Thompson sampling, the budget). */
export function adviseStage(
  db: Db,
  q: RoleQuestion & { role: string; workflow: string | null },
  takes: (e: Experiment, ticket: string) => boolean,
  noExperiment: boolean,
): RoleAdvice | null {
  if (isPinned(db, q.role) || levelFor(db, q.role) === 0) return null;
  const applied = stageInEffect(db, q);
  const fallback: RoleAdvice | null = applied
    ? { role: applied.after, note: `${applied.id}: ${applied.after} runs ${q.stage} (was ${applied.before})` }
    : null;
  if (!q.ticket || noExperiment) return fallback;
  const e = experiments.list(db, { kind: "stage", status: "running", role: q.role, task_type: q.stage }).find((x) => {
    const c = readStage(x.change);
    return c && inScope(c, q);
  });
  if (!e || !takes(e, q.ticket.id)) return fallback;
  const c = readStage(e.change) as StageChange;
  return {
    role: e.challenger,
    note: `${e.id}: testing ${e.challenger} against ${e.incumbent} on ${where(c)}`,
    tag: { experiment: e.id, arm: "challenger" },
  };
}

/** Whether this ticket already ran as a stage experiment's challenger. */
export const ranChallenger = (db: Db, e: Experiment, ticket: string) =>
  roleAdvisedStarts(db, e.id, e.started_at).some((s) => s.ticket === ticket);

/** Whether another challenger run fits the exploration budget: the tokens of runs started as a stage experiment's
 *  challenger since `since` under the budget's share of every run's. */
export function stageWithinBudget(db: Db, since: number): boolean {
  const b = budget(db);
  if (b.share <= 0) return false;
  const runs = scoredRuns(db, since);
  const total = runs.reduce((n, r) => n + r.tokens, 0);
  const mine = roleAdvisedStarts(db, null, since)
    .map((s) => runs.find((r) => r.ticket === s.ticket && r.role === s.role && r.started_at >= s.at - 60_000))
    .filter((r): r is ScoredRun => Boolean(r));
  return mine.reduce((n, r) => n + r.tokens, 0) <= b.share * total;
}
