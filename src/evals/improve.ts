// Improvements: a change to which configurations a role tries first for a type of work (kind route: one, or a list
// best first), or to the role itself, its prompt, description, skills, tools or budget (kind role), found by measuring
// and recorded with its report. At level 2 (apply) it takes effect at once and the person is told; at level 1 (propose) it waits
// for the person; at 0 (off), or on a pinned role, Radar records nothing and changes nothing. A change is undone with
// `radar improve revert`, and one that doesn't hold up after applying is reverted by Radar (the watch, step 3).
//
// An applied route improvement reaches work through a route advisor (src/harness/routes.ts): it puts the new
// configuration first for that role and type, and the person's switches and holds still decide what runs. An applied
// role improvement is written to the role through the role editor (src/roles/edit.ts), keeping the change that puts
// back what it replaced, so undoing it touches only its own fields. One that widens what the role may do is only
// proposed unless the person's autonomy ceiling is drive (versions.ts, mayWiden).

import { type Db, event, tx } from "../data/db.ts";
import { type RouteAdvice, type RouteQuestion, routeText } from "../harness/routes.ts";
import { isPerson } from "../lib/actor.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import type { RolePatch } from "../roles/edit.ts";
import { routeList, routesText } from "./arms.ts";
import { ImproveError, isPinned, levelFor, levelName } from "./controls.ts";
import * as improvements from "./data/improvements.ts";
import { taskType } from "./scorecard.ts";
import { readStage, type StageChange } from "./stages.ts";
import { applyChange, mayWiden, type RoleChangeRecord, readChange } from "./versions.ts";

export type Improvement = improvements.ImprovementRow;
/** Every type of a role's work. */
export const ANY_TYPE = "*";

export type Change = {
  role: string;
  taskType: string;
  before: string;
  after: string;
  report: string;
  experiment?: string | null;
  /** A change to the role itself (kind role), with its line for people; `home` is then needed to apply it. */
  role_change?: RoleChangeRecord;
  /** A change to which role runs a stage (kind stage): `before` and `after` are roles, and `role` is `before`. */
  stage_change?: StageChange;
};

/** Records a change Radar found, as its level for the role allows: applied (and any older one for the same role and
 *  type replaced), proposed, or refused when the role is off or pinned. Every change carries its report. */
export function recordImprovement(db: Db, actor: string, c: Change, home?: Home): Improvement {
  if (!c.report.trim()) throw new ImproveError("a change needs its report: what was found, in numbers");
  const rc = c.role_change;
  const sc = c.stage_change;
  if (rc && !home) throw new ImproveError("a change to a role needs Radar's home");
  const after = rc || sc ? c.after : routesText(routeList(c.after));
  const before = rc || sc ? c.before : routesText(routeList(c.before));
  const kind = rc ? "role" : sc ? "stage" : "route";
  if (after === before) throw new ImproveError(`${after} is already ${c.role}'s configuration`);
  if (isPinned(db, c.role))
    throw new ImproveError(`${c.role} is pinned: Radar doesn't change its configuration (radar improve unpin ${c.role})`);
  const level = levelFor(db, c.role);
  if (level === 0) throw new ImproveError(`improving ${c.role} is off (radar improve level propose|apply --role ${c.role})`);
  return tx(db, () => {
    const id = improvements.newId(db);
    const at = nowMs();
    const widens = rc && home ? mayWiden(home, actor, c.role, rc.patch) : null;
    const status = level === 2 && !widens ? "applied" : "proposed";
    if (status === "applied" && kind !== "role") replaceOlder(db, kind, c.role, c.taskType, at, actor, sc);
    const undo = status === "applied" && rc && home ? applyChange(db, home, actor, c.role, rc.patch) : null;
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
      kind,
      change: rc ? JSON.stringify(rc) : sc ? JSON.stringify(sc) : null,
      undo: undo ? JSON.stringify(undo) : null,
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
      ...(rc ? { kind: "role", change: rc.summary } : {}),
      ...(sc ? { kind: "stage", stage: sc.stage, ...(sc.workflow ? { workflow: sc.workflow } : {}) } : {}),
      ...(widens ? { waits: widens } : {}),
    });
    return improvements.get(db, id) as Improvement;
  });
}

/** Ends the applied change a new one replaces: the same role and type of work (kind route), or the same stage, scope
 *  and role replaced (kind stage). */
function replaceOlder(db: Db, kind: "route" | "stage", role: string, type: string, at: number, by: string, sc?: StageChange | null): void {
  for (const old of improvements.list(db, { role, task_type: type, status: "applied", kind }))
    if (kind === "route" || readStage(old.change)?.workflow === (sc?.workflow ?? null))
      improvements.patch(db, old.id, { status: "replaced", ended_at: at, ended_by: by });
}

const mustBe = (db: Db, id: string, status: Improvement["status"]): Improvement => {
  const i = improvements.get(db, id);
  if (!i) throw new ImproveError(`no improvement ${id} (radar improve lists them)`);
  if (i.status !== status) throw new ImproveError(`${id} is ${i.status}, not ${status}`);
  return i;
};

/** The person accepts a proposed change: it's applied, as if Radar had applied it. */
export function acceptImprovement(db: Db, actor: string, id: string, home?: Home): Improvement {
  if (!isPerson(actor)) throw new ImproveError("accepting a proposed change is the person's (radar improve accept)");
  return tx(db, () => {
    const i = mustBe(db, id, "proposed");
    if (isPinned(db, i.role)) throw new ImproveError(`${i.role} is pinned: unpin it first (radar improve unpin ${i.role})`);
    const at = nowMs();
    const rc = i.kind === "role" ? readChange(i.change) : null;
    if (rc && !home) throw new ImproveError("a change to a role needs Radar's home");
    if (i.kind !== "role") replaceOlder(db, i.kind, i.role, i.task_type, at, actor, readStage(i.change));
    const undo = rc && home ? applyChange(db, home, actor, i.role, rc.patch) : null;
    improvements.patch(db, id, { status: "applied", at, ...(undo ? { undo: JSON.stringify(undo) } : {}) });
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

/** Undoes an applied change: the role tries what it tried before, or (a role change) gets back the fields it changed.
 *  Anyone may: undoing only returns to what was, except putting back what widens the role, which is the person's. */
export function revertImprovement(db: Db, actor: string, id: string, why: string, home?: Home): Improvement {
  if (!why.trim()) throw new ImproveError('say why: radar improve revert <id> --why "…"');
  return tx(db, () => {
    const i = mustBe(db, id, "applied");
    if (i.undo) {
      if (!home) throw new ImproveError("undoing a change to a role needs Radar's home");
      const undo = JSON.parse(i.undo) as RolePatch;
      const refused = mayWiden(home, actor, i.role, undo);
      if (refused) throw new ImproveError(`undoing ${id} ${refused.replace(/^it /, "")}`);
      applyChange(db, home, actor, i.role, undo);
    }
    improvements.patch(db, id, { status: "reverted", ended_at: nowMs(), ended_by: actor, why: why.trim() });
    event(db, actor, "improvement_reverted", null, {
      id,
      role: i.role,
      type: i.task_type,
      before: i.before,
      after: i.after,
      why: why.trim(),
      ...(i.kind !== "route" ? { kind: i.kind } : {}),
    });
    return improvements.get(db, id) as Improvement;
  });
}

/** The configuration change in effect for a role's type of work: its own type's, else one for all its work. */
export function inEffect(db: Db, role: string, type: string): Improvement | undefined {
  const newest = (t: string) =>
    improvements.list(db, { role, task_type: t, status: "applied", kind: "route" }, { order: [["at", "desc"]], limit: 1 })[0];
  return newest(type) ?? (type === ANY_TYPE ? undefined : newest(ANY_TYPE));
}

/** Improvements, newest first: proposed and applied ones, and the rest within `limit`. */
export const listImprovements = (db: Db, limit = 20) => improvements.list(db, {}, { order: [["at", "desc"]], limit });

/** The kind of work a run about to start is (scorecard.ts, taskType). */
export const workType = (q: RouteQuestion) => taskType({ ...q.ticket, stage: q.stage ?? null, role: q.role });

/** The route advisor: puts an applied change's configuration first for its role and type of work. Nothing for a role
 *  that's off or pinned, which runs on its routes as written. */
export function adviseApplied(db: Db, q: RouteQuestion): RouteAdvice | null {
  if (isPinned(db, q.role) || levelFor(db, q.role) === 0) return null;
  const type = workType(q);
  const i = inEffect(db, q.role, type);
  if (!i) return null;
  const first = routeList(i.after);
  const listed = new Set(first.map(routeText));
  return {
    routes: [...first, ...q.routes.filter((r) => !listed.has(routeText(r)))],
    note: `${i.id}: ${i.after} first for ${q.role}'s ${i.task_type === ANY_TYPE ? "work" : `${type} work`} (was ${i.before})`,
  };
}
