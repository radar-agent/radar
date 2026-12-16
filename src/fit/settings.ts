// The person's settings for choosing configurations by fit (docs/plans/matching.md, "Choosing"): whether fit chooses
// (`on`), only logs what it would have chosen (`shadow`, the default), or does nothing (`off`); and the floors, the
// chance of success a configuration must have at its cautious end (p20) before it may take work, by the work's stakes
// and how well a check catches a miss. Only the person sets them: an agent that could lower a floor would be deciding
// how much risk its own work runs. Each change is an event.

import { type Db, event } from "../data/db.ts";
import { isPerson } from "../lib/actor.ts";
import { nowMs } from "../lib/time.ts";
import * as settings from "./data/fit-settings.ts";
import { FitError } from "./profile.ts";

export const MODES = ["off", "shadow", "on"] as const;
export type Mode = (typeof MODES)[number];
export const DEFAULT_MODE: Mode = "shadow";

export const STAKES = ["standard", "full"] as const;
export type Stakes = (typeof STAKES)[number];
export const CHECKS = ["strong", "weak"] as const;
export type Check = (typeof CHECKS)[number];
export type Floors = Record<Stakes, Record<Check, number>>;
/** The floors until the person sets their own: a cheap, reliable check makes a miss cheap to catch, so it's lower. */
export const DEFAULT_FLOORS: Floors = { standard: { strong: 0.6, weak: 0.75 }, full: { strong: 0.85, weak: 0.9 } };
/** The checkability score (0 to 5) from which a ticket's check counts as strong: a test or a typed reply proves it. */
export const STRONG_CHECK = 3;

export const PERSON_ONLY =
  "how Radar chooses configurations by fit, its floors and the limits on reducing and splitting work are the person's: an agent never changes them";
const mustBePerson = (actor: string) => {
  if (!isPerson(actor)) throw new FitError(`${PERSON_ONLY} (ask them: radar fit routing off|shadow|on, radar fit floor …)`);
};

export function routingMode(db: Db): Mode {
  const v = settings.get(db, "routing")?.value;
  return MODES.includes(v as Mode) ? (v as Mode) : DEFAULT_MODE;
}

export function floors(db: Db): Floors {
  const v = settings.get(db, "floors")?.value as Partial<Record<Stakes, Partial<Record<Check, number>>>> | undefined;
  const out = structuredClone(DEFAULT_FLOORS);
  for (const s of STAKES) for (const c of CHECKS) if (typeof v?.[s]?.[c] === "number") out[s][c] = v[s][c] as number;
  return out;
}

export function setRouting(db: Db, actor: string, mode: string): Mode {
  mustBePerson(actor);
  if (!MODES.includes(mode as Mode)) throw new FitError(`routing is ${MODES.join(", ")}`);
  const was = routingMode(db);
  settings.put(db, { key: "routing", value: mode, by: actor, at: nowMs() });
  event(db, actor, "fit_routing_set", null, { mode, was });
  return mode as Mode;
}

/** Sets one floor: the chance of success, 0.5 to 0.99, a configuration needs at its cautious end for work of these
 *  stakes and this check. */
export function setFloor(db: Db, actor: string, stakes: string, check: string, value: number): Floors {
  mustBePerson(actor);
  if (!STAKES.includes(stakes as Stakes)) throw new FitError(`stakes are ${STAKES.join(" or ")} (the ticket's risk)`);
  if (!CHECKS.includes(check as Check)) throw new FitError(`a check is ${CHECKS.join(" or ")}`);
  if (!(value >= 0.5 && value <= 0.99)) throw new FitError("a floor is a chance from 0.5 to 0.99");
  const f = floors(db);
  const was = f[stakes as Stakes][check as Check];
  f[stakes as Stakes][check as Check] = value;
  settings.put(db, { key: "floors", value: f, by: actor, at: nowMs() });
  event(db, actor, "fit_floor_set", null, { stakes, check, value, was });
  return f;
}

/** The stop rules' limits on reducing and splitting work no configuration clears (src/fit/reduce.ts): how many levels
 *  of split a tree may go (1 to 3), and its one budget, in tickets fit files and in tokens its tickets spend. */
export type Limits = { depth: number; tickets: number; tokens: number };
export const DEFAULT_LIMITS: Limits = { depth: 2, tickets: 12, tokens: 20_000_000 };
export const MAX_DEPTH = 3;

export function limits(db: Db): Limits {
  const v = settings.get(db, "limits")?.value as Partial<Limits> | undefined;
  return {
    depth: typeof v?.depth === "number" ? v.depth : DEFAULT_LIMITS.depth,
    tickets: typeof v?.tickets === "number" ? v.tickets : DEFAULT_LIMITS.tickets,
    tokens: typeof v?.tokens === "number" ? v.tokens : DEFAULT_LIMITS.tokens,
  };
}

/** Sets any of the limits: depth 1 to 3, tickets 2 to 100, tokens at least 100,000. */
export function setLimits(db: Db, actor: string, p: Partial<Limits>): Limits {
  mustBePerson(actor);
  if (p.depth !== undefined && !(Number.isInteger(p.depth) && p.depth >= 1 && p.depth <= MAX_DEPTH))
    throw new FitError(`depth is 1 to ${MAX_DEPTH} levels of split`);
  if (p.tickets !== undefined && !(Number.isInteger(p.tickets) && p.tickets >= 2 && p.tickets <= 100))
    throw new FitError("a tree's tickets are 2 to 100");
  if (p.tokens !== undefined && !(Number.isInteger(p.tokens) && p.tokens >= 100_000))
    throw new FitError("a tree's tokens are at least 100000");
  const was = limits(db);
  const now = { ...was, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) } as Limits;
  settings.put(db, { key: "limits", value: now, by: actor, at: nowMs() });
  event(db, actor, "fit_limits_set", null, { ...now, was });
  return now;
}
