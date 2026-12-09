// Improvements: a change to which configuration a role tries first for a type of work, found by measuring and recorded
// with its report. At level 2 (apply) it takes effect at once and the person is told; at level 1 (propose) it waits
// for the person; at 0 (off), or on a pinned role, Radar records nothing and changes nothing. A change is undone with
// `radar improve revert`, and one that doesn't hold up after applying is reverted by Radar (the watch, step 3).
//
// An applied improvement reaches work through a route advisor (src/harness/routes.ts): it puts the new configuration
// first for that role and type, and the person's switches and holds still decide what runs.

import { type Db, event, tx } from "../data/db.ts";
import { parseRoute, type RouteAdvice, type RouteQuestion, routeText } from "../harness/routes.ts";
import { isPerson } from "../lib/actor.ts";
import { nowMs } from "../lib/time.ts";
import { ImproveError, isPinned, levelFor, levelName } from "./controls.ts";
import * as improvements from "./data/improvements.ts";
import { taskType } from "./scorecard.ts";

export type Improvement = improvements.ImprovementRow;
/** Every type of a role's work. */
export const ANY_TYPE = "*";

export type Change = { role: string; taskType: string; before: string; after: string; report: string; experiment?: string | null };

/** Records a change Radar found, as its level for the role allows: applied (and any older one for the same role and
 *  type replaced), proposed, or refused when the role is off or pinned. Every change carries its report. */
export function recordImprovement(db: Db, actor: string, c: Change): Improvement {
  if (!c.report.trim()) throw new ImproveError("a change needs its report: what was found, in numbers");
  const after = routeText(parseRoute(c.after));
  const before = routeText(parseRoute(c.before));
  if (after === before) throw new ImproveError(`${after} is already ${c.role}'s configuration`);
  if (isPinned(db, c.role))
    throw new ImproveError(`${c.role} is pinned: Radar doesn't change its configuration (radar improve unpin ${c.role})`);
  const level = levelFor(db, c.role);
  if (level === 0) throw new ImproveError(`improving ${c.role} is off (radar improve level propose|apply --role ${c.role})`);
  return tx(db, () => {
    const id = improvements.newId(db);
    const at = nowMs();
    const status = level === 2 ? "applied" : "proposed";
    if (status === "applied") replaceOlder(db, c.role, c.taskType, at, actor);
    improvements.insert(db, {
      id,
      experiment: c.experiment ?? null,
      role: c.role,
      task_type: c.taskType,
      before,
      after,
      status,
      report: c.report.trim(),
      at,
    });
    event(db, actor, status === "applied" ? "improvement_applied" : "improvement_proposed", null, {
      id,
      role: c.role,
      type: c.taskType,
      before,
      after,
      report: c.report.trim(),
      experiment: c.experiment ?? null,
      level: levelName(level),
    });
    return improvements.get(db, id) as Improvement;
  });
}

function replaceOlder(db: Db, role: string, type: string, at: number, by: string): void {
  for (const old of improvements.list(db, { role, task_type: type, status: "applied" }))
    improvements.patch(db, old.id, { status: "replaced", ended_at: at, ended_by: by });
}

const mustBe = (db: Db, id: string, status: Improvement["status"]): Improvement => {
  const i = improvements.get(db, id);
  if (!i) throw new ImproveError(`no improvement ${id} (radar improve lists them)`);
  if (i.status !== status) throw new ImproveError(`${id} is ${i.status}, not ${status}`);
  return i;
};

/** The person accepts a proposed change: it's applied, as if Radar had applied it. */
export function acceptImprovement(db: Db, actor: string, id: string): Improvement {
  if (!isPerson(actor)) throw new ImproveError("accepting a proposed change is the person's (radar improve accept)");
  return tx(db, () => {
    const i = mustBe(db, id, "proposed");
    if (isPinned(db, i.role)) throw new ImproveError(`${i.role} is pinned: unpin it first (radar improve unpin ${i.role})`);
    const at = nowMs();
    replaceOlder(db, i.role, i.task_type, at, actor);
    improvements.patch(db, id, { status: "applied", at });
    event(db, actor, "improvement_applied", null, {
      id,
      role: i.role,
      type: i.task_type,
      before: i.before,
      after: i.after,
      report: i.report,
      experiment: i.experiment,
      accepted: true,
    });
    return improvements.get(db, id) as Improvement;
  });
}

/** The person turns down a proposed change. */
export function rejectImprovement(db: Db, actor: string, id: string, why: string): Improvement {
  if (!isPerson(actor)) throw new ImproveError("turning down a proposed change is the person's (radar improve reject)");
  return tx(db, () => {
    mustBe(db, id, "proposed");
    improvements.patch(db, id, { status: "rejected", ended_at: nowMs(), ended_by: actor, why: why || null });
    event(db, actor, "improvement_rejected", null, { id, why: why || null });
    return improvements.get(db, id) as Improvement;
  });
}

/** Undoes an applied change: the role tries what it tried before. Anyone may: undoing only returns to what was. */
export function revertImprovement(db: Db, actor: string, id: string, why: string): Improvement {
  if (!why.trim()) throw new ImproveError('say why: radar improve revert <id> --why "…"');
  return tx(db, () => {
    const i = mustBe(db, id, "applied");
    improvements.patch(db, id, { status: "reverted", ended_at: nowMs(), ended_by: actor, why: why.trim() });
    event(db, actor, "improvement_reverted", null, {
      id,
      role: i.role,
      type: i.task_type,
      before: i.before,
      after: i.after,
      why: why.trim(),
    });
    return improvements.get(db, id) as Improvement;
  });
}

/** The change in effect for a role's type of work: its own type's, else one for all its work. */
export function inEffect(db: Db, role: string, type: string): Improvement | undefined {
  const newest = (t: string) => improvements.list(db, { role, task_type: t, status: "applied" }, { order: [["at", "desc"]], limit: 1 })[0];
  return newest(type) ?? (type === ANY_TYPE ? undefined : newest(ANY_TYPE));
}

/** Improvements, newest first: proposed and applied ones, and the rest within `limit`. */
export const listImprovements = (db: Db, limit = 20) => improvements.list(db, {}, { order: [["at", "desc"]], limit });

/** The route advisor: puts an applied change's configuration first for its role and type of work. Nothing for a role
 *  that's off or pinned, which runs on its routes as written. */
export function adviseApplied(db: Db, q: RouteQuestion): RouteAdvice | null {
  if (isPinned(db, q.role) || levelFor(db, q.role) === 0) return null;
  const type = taskType(q.ticket);
  const i = inEffect(db, q.role, type);
  if (!i) return null;
  const first = parseRoute(i.after);
  const rest = q.routes.filter((r) => routeText(r) !== i.after);
  return {
    routes: [first, ...rest],
    note: `${i.id}: ${i.after} first for ${q.role}'s ${i.task_type === ANY_TYPE ? "work" : `${type} work`} (was ${i.before})`,
  };
}
