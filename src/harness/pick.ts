// Which configuration a piece of work starts on now: the one choice the conductor makes for a ticket's worker and the
// lead's briefing shows per role, so the two can't disagree. Rules beyond the role's list: a layer the person switched
// off never runs; a frontier stage's work (a plan), and a ticket moved off small models (`ESCALATED`), never run on a
// small model.
import type { Config, HarnessName } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { loadRole } from "../roles/roles.ts";
import { stageDef } from "../tasks/stages.ts";
import { layerOff } from "./catalog.ts";
import { modelInfo } from "./registry.ts";
import {
  accountOf,
  advise,
  parseRoute,
  pickRoute,
  type Route,
  type RouteChoice,
  type RouteQuestion,
  routeChoice,
  routesFor,
  routeText,
} from "./routes.ts";

/** The label on a ticket that left small models: it never runs on one again. */
export const ESCALATED = "escalated";

/** Whether a configuration is a small model: tagged `small` on the Models page, or a model on a server you run (a local
 *  model) unless it's tagged `frontier`. */
export function isSmall(cfg: Pick<Config, "catalog">, route: Route | string): boolean {
  const r = typeof route === "string" ? parseRoute(route) : route;
  const key = routeText({ ...r, effort: null });
  const tags = cfg.catalog.models?.[key]?.tags ?? [];
  if (tags.includes("small")) return true;
  if (tags.includes("frontier")) return false;
  return modelInfo(r).custom;
}

/** The work: a role, the stage it runs (src/tasks/stages.ts), and what a ticket adds (its own configuration, its
 *  labels). */
export type Work = { role: string; stage?: string; model?: string | null; labels?: string[] };

/** The configuration `w` starts on now, or why none can. `installed`: whether a harness is on this machine; `held`:
 *  why a configuration's connection, or its model there, can't start work now, or null; `fits` and `ownServer`: what a worker machine adds. */
export function routeForWork(
  cfg: Config,
  home: Home,
  w: Work,
  o: {
    installed: (h: HarnessName) => boolean;
    held: (account: string, route: Route) => string | null;
    fits?: (r: Route) => string | null;
    ownServer?: (r: Route) => boolean;
    /** Asks the route advisors (ROUTE_ADVISORS) to reorder or add to the list: only where the run will start, and
     *  never over the work's own model. */
    advise?: Omit<RouteQuestion, "routes" | "blocked">;
  },
):
  | { route: Route; account: string; index: number; advice: ReturnType<typeof advise>["advice"]; choice: RouteChoice }
  | { route: null; why: string } {
  let tier: "frontier" | "small" = "frontier";
  try {
    tier = loadRole(home, w.role).tier;
  } catch {}
  const r = routesFor(cfg, w.role, tier, o.installed, w.model ?? null);
  const legacy = r.from.startsWith("harness ");
  const available = (h: HarnessName) => legacy || o.installed(h);
  const blocked = (x: Route) => {
    const info = modelInfo(x);
    const frontier = Boolean(w.stage && stageDef(w.stage)?.frontier);
    if ((frontier || w.labels?.includes(ESCALATED)) && isSmall(cfg, x))
      return frontier ? `${w.stage} runs on a frontier model` : "moved off small models";
    return layerOff(cfg, x, { custom: info.custom || Boolean(o.ownServer?.(x)), supported: info.efforts }) ?? o.fits?.(x) ?? null;
  };
  const cannot = (x: Route) => (available(x.harness) ? null : `${x.harness} isn't installed`) ?? blocked(x) ?? o.held(accountOf(x), x);
  const a =
    o.advise && !w.model
      ? advise({ ...o.advise, ...(w.stage ? { stage: w.stage } : {}), routes: r.routes, blocked: cannot })
      : { routes: r.routes, advice: null };
  const p = pickRoute(a.routes, { available, held: o.held, blocked });
  if (p.route)
    return {
      route: p.route,
      account: p.account,
      index: p.index,
      advice: a.advice,
      choice: routeChoice({ role: w.role, stage: w.stage, from: r.from }, a.routes, p, a.advice),
    };
  return { route: null, why: `no route for ${w.role} can run now (${r.from}): ${p.skipped.map((x) => `${x.route}: ${x.why}`).join("; ")}` };
}
