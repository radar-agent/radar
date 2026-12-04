// The catalog settings: which harnesses, connections, models and effort levels Radar may use, and what each connection
// may spend. Kept in config.json under `catalog`, set from the Models page or `radar models enable|disable|budget|note`.
//
//   harnesses   {"pi": {"enabled": false}}                       a whole harness off
//   connections {"pi/openrouter": {"models": "pick", "budgets": [{"window": "day", "usd": 20, "action": "warn"}]}}
//               models "pick": only the models switched on are used (the default for hosted catalogs, which list
//               hundreds); "all": every model it offers (the default for Claude Code and servers you run)
//   models      {"claude/subscription/opus": {"efforts": {"max": false}, "notes": "best for hard bugs", "tags": ["deep"]}}
//   privacy     {"noTraining": true}   never run a configuration whose provider may train on what it's sent
//               (src/harness/data-use.ts); a connection marked {"checked": true} is one the person has checked: its
//               account setting is off, or its terms don't train
//
// A provider's own limit (a usage limit, a key's credit cap) is what really stops a connection; Radar holds it when the
// harness reports one (src/harness/holds.ts). A cap here tracks spend in Radar's own usage log against a window,
// to compare with the provider's: by default it warns; set to hold, it holds the connection like a limit.
import type { Db } from "../data/db.ts";
import { spentSince } from "../data/queries/harness.ts";
import type { Config } from "../lib/config.ts";
import {
  type Budget,
  CatalogError,
  type CatalogSettings,
  type ConnectionSettings,
  type ModelSettings,
  validateCatalog,
} from "../lib/config-sections.ts";
import { EFFORT_LEVELS, type EffortLevel, nearestEffort } from "../lib/effort.ts";
import { localZone, nowMs } from "../lib/time.ts";
import type { DataUse } from "./data-use.ts";
import { adapterOf, dataUse, harnessLabel, harnessNames } from "./registry.ts";
import { accountOf, modelKey, type Route } from "./routes.ts";

// The catalog's shape is checked when config.json loads, so it lives with the config (src/lib/config-sections.ts).
export { type Budget, CatalogError, type CatalogSettings, type ConnectionSettings, type ModelSettings, validateCatalog };

/** Whether a connection's catalog is opt-in by default: hosted catalogs list hundreds of models, so you pick (its
 *  harness's adapter says which). */
export const pickByDefault = (harness: string, connection: string | null, custom: boolean) =>
  Boolean(connection) && (adapterOf(harness)?.pickByDefault(connection as string, custom) ?? false);

const cat = (cfg: Config): CatalogSettings => cfg.catalog ?? {};

/** Why a configuration can't run because a layer is switched off, or null. `custom`: its connection is a server you
 *  run. `supported`: the effort levels its model has (null when unknown). */
export function layerOff(cfg: Config, r: Route, o: { custom?: boolean; supported?: EffortLevel[] | null } = {}): string | null {
  const c = cat(cfg);
  if (c.harnesses?.[r.harness]?.enabled === false) return `${harnessLabel(r.harness)} is switched off`;
  // Your privacy switch comes before the rest: it holds for a harness's own default too.
  if (c.privacy?.noTraining) {
    const d = trainsFor(cfg, r, dataUse(r, Boolean(o.custom)));
    if (d.trains !== "no")
      return `${r.model ?? `${harnessLabel(r.harness)}'s default`} may be trained on what it's sent (${d.why}), and you've chosen models that aren't`;
  }
  if (!r.connection) return null; // a harness's own default: nothing more to switch
  const conn = c.connections?.[accountOf(r)];
  if (conn?.enabled === false) return `${accountOf(r)} is switched off`;
  if (!r.model) return null;
  const m = c.models?.[modelKey(r)];
  const mode = conn?.models ?? (pickByDefault(r.harness, r.connection, Boolean(o.custom)) ? "pick" : "all");
  if (m?.enabled === false) return `${r.model} is switched off`;
  if (mode === "pick" && m?.enabled !== true) return `${r.model} isn't switched on for ${accountOf(r)} (it only uses the models you pick)`;
  if (r.effort) {
    if (o.supported && !o.supported.includes(r.effort)) return `${r.model} has no ${r.effort} effort`;
    if (m?.efforts?.[r.effort] === false) return `${r.effort} effort is switched off for ${r.model}`;
  }
  return null;
}

/** A configuration's answer once the person's check counts: a "setting" or "unknown" they've checked is a "no". */
export function trainsFor(cfg: Config, r: Pick<Route, "harness" | "connection">, d: DataUse): DataUse {
  const checked = cat(cfg).connections?.[accountOf(r)]?.checked === true;
  return checked && (d.trains === "setting" || d.trains === "unknown")
    ? { trains: "no", why: "you checked it doesn't train", ...(d.check ? { check: d.check } : {}) }
    : d;
}

/** The effort a run uses: the configuration's own (@high), else the requested one (the ticket's), moved to the nearest
 *  level the model has and you've left on, preferring lower. Null when the model has no effort setting. */
export function effortFor(cfg: Config, r: Route, requested: EffortLevel | null, supported: EffortLevel[] | null): EffortLevel | null {
  const levels = (supported ?? adapterOf(r.harness)?.efforts ?? [...EFFORT_LEVELS]).filter(
    (e) => cat(cfg).models?.[modelKey(r)]?.efforts?.[e] !== false,
  );
  if (!levels.length) return null;
  if (r.effort) return levels.includes(r.effort) ? r.effort : null;
  if (!requested) return null;
  return nearestEffort(levels, requested);
}

/** When the current window of a cap started. */
export function windowStart(w: Budget["window"], now = nowMs()): number {
  const d = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(localZone(now)).startOfDay();
  const start = w === "day" ? d : w === "week" ? d.subtract({ days: d.dayOfWeek - 1 }) : d.with({ day: 1 });
  return start.epochMilliseconds;
}
export function windowEnd(w: Budget["window"], now = nowMs()): number {
  const s = Temporal.Instant.fromEpochMilliseconds(windowStart(w, now)).toZonedDateTimeISO(localZone(now));
  return (w === "day" ? s.add({ days: 1 }) : w === "week" ? s.add({ weeks: 1 }) : s.add({ months: 1 })).epochMilliseconds;
}

/** What a connection has spent in a window, by Radar's own usage log. */
export const spent = (db: Db, account: string, since: number): number => spentSince(db, account, since);

export type BudgetState = Budget & { spent: number; over: boolean; resets: number };
export function budgetsOf(db: Db, cfg: Config, account: string, now = nowMs()): BudgetState[] {
  return (cat(cfg).connections?.[account]?.budgets ?? []).map((b) => {
    const s = spent(db, account, windowStart(b.window, now));
    return { ...b, spent: s, over: s >= b.usd, resets: windowEnd(b.window, now) };
  });
}

/** A cap set to hold that's been reached: the connection is held until its window resets. */
export function budgetHold(db: Db, cfg: Config, account: string, now = nowMs()): { until: number; why: string } | null {
  const over = budgetsOf(db, cfg, account, now)
    .filter((b) => b.over && b.action === "hold")
    .sort((a, b) => b.resets - a.resets)[0];
  return over ? { until: over.resets, why: `spent $${over.spent.toFixed(2)} of its $${over.usd} ${over.window} cap` } : null;
}

// ---------------------------------------------------------------------------------------------------- changing it

/** One change to the catalog, as the Models page and `radar models` send them. A target is a harness (`pi`), a
 *  connection (`pi/openrouter`) or a model (`pi/openrouter/deepseek/deepseek-v4-pro`). */
export type CatalogOp =
  | { op: "switch"; target: string; on: boolean | null; effort?: EffortLevel }
  | { op: "mode"; connection: string; mode: "all" | "pick" | null }
  | { op: "budgets"; connection: string; budgets: Budget[] }
  | { op: "note"; target: string; notes?: string; tags?: string[] }
  | { op: "add"; connection: string; model: string }
  | { op: "forget"; target: string }
  | { op: "privacy"; noTraining: boolean }
  | { op: "checked"; connection: string; on: boolean };

function targetKind(t: string): "harness" | "connection" | "model" {
  if (/^[a-z][a-z0-9-]*$/.test(t)) {
    if (!adapterOf(t)) throw new CatalogError(`${t} isn't a harness Radar knows (${harnessNames().join(", ")})`);
    return "harness";
  }
  if (/^[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(t)) return "connection";
  if (/^[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9-]*\/.+$/.test(t)) return "model";
  throw new CatalogError(`${t} isn't a harness (pi), a connection (pi/openrouter) or a model (pi/openrouter/<model>)`);
}

/** Applies changes to a copy of the catalog and returns it; validates the result. `on: null` returns a switch to its
 *  default (hosted catalogs: off until picked; everything else: on). */
export function applyCatalog(current: CatalogSettings, ops: CatalogOp[]): CatalogSettings {
  const c: CatalogSettings = structuredClone(current ?? {});
  const harnesses = (c.harnesses ??= {});
  const connections = (c.connections ??= {});
  const models = (c.models ??= {});
  const tidy = <T extends object>(o: Record<string, T>, k: string) => {
    if (
      o[k] &&
      !Object.values(o[k] as object).some(
        (v) =>
          v !== undefined &&
          !(Array.isArray(v) && !v.length) &&
          !(typeof v === "object" && v && !Array.isArray(v) && !Object.keys(v).length),
      )
    )
      delete o[k];
  };
  for (const op of ops) {
    if (op.op === "switch") {
      const kind = targetKind(op.target);
      if (op.effort) {
        if (kind !== "model") throw new CatalogError("an effort level is switched on a model");
        if (!EFFORT_LEVELS.includes(op.effort)) throw new CatalogError(`${op.effort} isn't an effort level`);
        const m = (models[op.target] ??= {});
        const e = (m.efforts ??= {});
        if (op.on === null || op.on === true) delete e[op.effort];
        else e[op.effort] = false;
        tidy(models, op.target);
        continue;
      }
      const bag = kind === "harness" ? harnesses : kind === "connection" ? connections : models;
      const entry = (bag[op.target] ??= {}) as { enabled?: boolean };
      if (op.on === null) delete entry.enabled;
      else entry.enabled = op.on;
      tidy(bag as Record<string, object>, op.target);
    } else if (op.op === "mode") {
      targetKind(op.connection) === "connection" ||
        (() => {
          throw new CatalogError(`${op.connection} isn't a connection`);
        })();
      const entry = (connections[op.connection] ??= {});
      if (op.mode === null) delete entry.models;
      else entry.models = op.mode;
      tidy(connections, op.connection);
    } else if (op.op === "budgets") {
      targetKind(op.connection) === "connection" ||
        (() => {
          throw new CatalogError(`${op.connection} isn't a connection`);
        })();
      const entry = (connections[op.connection] ??= {});
      entry.budgets = op.budgets;
      tidy(connections, op.connection);
    } else if (op.op === "note") {
      const kind = targetKind(op.target);
      if (kind === "harness") throw new CatalogError("notes go on a connection or a model");
      const bag = kind === "connection" ? connections : models;
      const entry = (bag[op.target] ??= {}) as { notes?: string; tags?: string[] };
      if (op.notes !== undefined) entry.notes = op.notes.trim() || undefined;
      if (op.tags !== undefined) {
        if (kind !== "model") throw new CatalogError("tags go on a model");
        if (!op.tags.every((t) => /^[a-z0-9][a-z0-9 -]{0,23}$/i.test(t)))
          throw new CatalogError("tags are short words: fast, careful, ui, cheap");
        entry.tags = [...new Set(op.tags.map((t) => t.toLowerCase()))];
      }
      tidy(bag as Record<string, object>, op.target);
    } else if (op.op === "add") {
      targetKind(op.connection) === "connection" ||
        (() => {
          throw new CatalogError(`${op.connection} isn't a connection`);
        })();
      if (!op.model.trim() || /\s/.test(op.model.trim())) throw new CatalogError("a model id has no spaces (as the provider writes it)");
      models[`${op.connection}/${op.model.trim()}`] = {
        ...(models[`${op.connection}/${op.model.trim()}`] ?? {}),
        added: true,
        enabled: true,
      };
    } else if (op.op === "privacy") {
      c.privacy = { ...(c.privacy ?? {}), noTraining: op.noTraining === true };
      if (!c.privacy.noTraining) delete c.privacy;
    } else if (op.op === "checked") {
      targetKind(op.connection) === "connection" ||
        (() => {
          throw new CatalogError(`${op.connection} isn't a connection`);
        })();
      const entry = (connections[op.connection] ??= {});
      if (op.on) entry.checked = true;
      else delete entry.checked;
      tidy(connections, op.connection);
    } else if (op.op === "forget") {
      const kind = targetKind(op.target);
      if (kind === "harness") delete harnesses[op.target];
      else if (kind === "connection") delete connections[op.target];
      else delete models[op.target];
    }
  }
  validateCatalog(c);
  return c;
}
