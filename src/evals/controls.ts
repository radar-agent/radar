// The person's controls on what Radar may change about itself (docs/plans/evals.md, "Who decides"): the improvement
// level (off, propose, apply; apply unless they say otherwise), pins (a pinned role keeps the routes the person
// wrote), and the exploration budget experiments may use. Only the person sets them: an agent that could raise its
// own level or unpin a role would be deciding its own limits. Each change is an event.

import { type Db, event } from "../data/db.ts";
import { isPerson } from "../lib/actor.ts";
import { nowMs } from "../lib/time.ts";
import * as budgets from "./data/improve-budget.ts";
import * as controls from "./data/improve-controls.ts";

export class ImproveError extends Error {}

export const LEVELS = ["off", "propose", "apply"] as const;
export type Level = 0 | 1 | 2;
export const levelName = (l: Level) => LEVELS[l];
/** A level from its name or number, or null. */
export function parseLevel(s: string): Level | null {
  const i = /^[0-2]$/.test(s) ? Number(s) : LEVELS.indexOf(s as (typeof LEVELS)[number]);
  return i >= 0 ? (i as Level) : null;
}

/** Applying what wins is the default: the person gates only where they say so. */
export const DEFAULT_LEVEL: Level = 2;
/** The share of each connection's use experiments may take, unless the person sets another. */
export const DEFAULT_SHARE = 0.1;
/** Every role without its own row. */
export const ALL = "*";

export const PERSON_ONLY = "Radar's limits on improving itself are the person's: an agent never changes its own level, pins or budget";
const mustBePerson = (actor: string) => {
  if (!isPerson(actor)) throw new ImproveError(`${PERSON_ONLY} (ask them: radar improve level|pin|budget)`);
};

/** A role's level: its own, else every role's, else apply. */
export function levelFor(db: Db, role: string): Level {
  return (controls.get(db, role)?.level ?? controls.get(db, ALL)?.level ?? DEFAULT_LEVEL) as Level;
}

/** Whether the person pinned this role: Radar measures it but never changes its configuration. */
export const isPinned = (db: Db, role: string) => controls.get(db, role)?.pinned === 1;

/** The limits on experiments: the share of each connection's use, and a cap a month in dollars on metered ones. */
export function budget(db: Db): { share: number; monthlyUsd: number | null } {
  const b = budgets.get(db);
  return { share: b?.share ?? DEFAULT_SHARE, monthlyUsd: b?.monthly_usd ?? null };
}

/** Sets the level for one role, or for every role (`role` '*'). */
export function setLevel(db: Db, actor: string, level: Level, role = ALL): void {
  mustBePerson(actor);
  const was = role === ALL ? levelFor(db, ALL) : (controls.get(db, role)?.level ?? null);
  controls.upsert(db, { role, level, by: actor, at: nowMs() });
  event(db, actor, "improve_level_set", null, { role, level: levelName(level), was: was === null ? null : levelName(was as Level) });
}

/** Lets a role follow every role's level again. */
export function clearLevel(db: Db, actor: string, role: string): void {
  mustBePerson(actor);
  if (role === ALL) throw new ImproveError("every role's level can't be cleared: set it (radar improve level off|propose|apply)");
  controls.upsert(db, { role, level: null, by: actor, at: nowMs() });
  event(db, actor, "improve_level_set", null, { role, level: null });
}

/** Pins or unpins a role. */
export function pin(db: Db, actor: string, role: string, on: boolean): void {
  mustBePerson(actor);
  if (role === ALL) throw new ImproveError("pin a role by name (radar improve level off stops every change)");
  controls.upsert(db, { role, pinned: on, by: actor, at: nowMs() });
  event(db, actor, on ? "improve_pinned" : "improve_unpinned", null, { role });
}

/** Sets the exploration budget: `share` 0 to 0.5 of each connection's use, `monthlyUsd` null for no cap. */
export function setBudget(db: Db, actor: string, b: { share?: number; monthlyUsd?: number | null }): void {
  mustBePerson(actor);
  const now = budget(db);
  const share = b.share ?? now.share;
  const monthlyUsd = b.monthlyUsd !== undefined ? b.monthlyUsd : now.monthlyUsd;
  if (!(share >= 0 && share <= 0.5)) throw new ImproveError("the share is 0% to 50% of each connection's use");
  if (monthlyUsd !== null && !(monthlyUsd >= 0)) throw new ImproveError("the monthly cap is dollars, 0 or more (none: no cap)");
  budgets.set(db, { share, monthlyUsd, by: actor, at: nowMs() });
  event(db, actor, "improve_budget_set", null, { share, monthlyUsd, was: now });
}

/** Every role with a row of its own, and every role's. */
export const controlRows = (db: Db) => controls.list(db, {}, { order: [["role", "asc"]] });
