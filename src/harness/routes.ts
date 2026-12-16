// Configurations: the four layers a worker runs on, and the ordered lists (routes) each role tries them in.
//
//   harness     the agent runtime: claude (Claude Code), pi, codex; each an adapter in src/harness/registry.ts
//   connection  how that harness reaches models and who pays: claude/subscription, claude/api, pi/openrouter,
//               pi/openai, pi/<a server you run>
//   model       the model itself: opus, fable; deepseek/deepseek-v4-pro on OpenRouter; qwen3-coder:30b on your server
//   effort      how hard it thinks: low…max on Claude Code, off…max on pi (per model); empty: the ticket's effort
//
// Written `harness/connection/model@effort`: `claude/subscription/opus@high`, `pi/openrouter/deepseek/deepseek-v4-pro`.
// Also read: `claude:opus` is claude/subscription/opus, `pi:openrouter/x/y` is pi/openrouter/x/y, and `claude` or `pi`
// alone is that harness's own default.
//
// Each layer can be switched off (src/harness/catalog.ts); a configuration runs only when all four are on. A usage limit
// or a spending cap holds a connection, so work falls through to a role's next configuration.
import type { Db } from "../data/db.ts";
import type { Config, HarnessName, Tier } from "../lib/config.ts";
import { parseRoute, type Route, RouteError, SCRIPT_ROUTE_TEXT, validateRoutes } from "../lib/config-sections.ts";
import { EFFORT_LEVELS, type EffortLevel } from "../lib/effort.ts";
import type { Home } from "../lib/home.ts";
import { point } from "../lib/modules.ts";
import { modelFor } from "./harness.ts";
import { adapter, harnessLabel } from "./registry.ts";

export { EFFORT_LEVELS, type EffortLevel, parseRoute, type Route, RouteError, validateRoutes };

export function routeText(r: Route): string {
  if (!r.connection || !r.model) return r.harness;
  return `${r.harness}/${r.connection}/${r.model}${r.effort ? `@${r.effort}` : ""}`;
}

/** What a script role's run records as its configuration: it starts no agent, so no harness, model or connection is
 *  involved, and no limit, hold or switch applies to it. No harness adapter is named `script`. */
export const SCRIPT_ROUTE: Route = parseRoute(SCRIPT_ROUTE_TEXT);
export const isScriptRoute = (r: string | Route | null | undefined): boolean =>
  (typeof r === "string" ? r : r?.harness) === SCRIPT_ROUTE.harness;

/** The connection a configuration counts against: a limit or a spending cap on it holds only its configurations. */
export const accountOf = (r: Pick<Route, "harness" | "connection">) => `${r.harness}/${r.connection ?? "default"}`;
/** The model a configuration names, without its effort: what the model switches and scorecards are keyed by. */
export const modelKey = (r: Route) => `${r.harness}/${r.connection ?? "default"}/${r.model ?? "default"}`;
export { harnessModel } from "./registry.ts";

/** The single-harness `harness` setting as a configuration. `auto` is pi when installed. */
export function legacyRoute(cfg: Config, tier: Tier, available: (h: HarnessName) => boolean): Route {
  const harness: HarnessName = cfg.harness === "auto" ? (available("pi") ? "pi" : "claude") : cfg.harness;
  return adapter(harness).legacyRoute(modelFor(cfg, harness, tier));
}

/** A role's configurations, best first: the ticket's own when it names one, then the role's list, then `*`'s, else
 *  the `harness` setting. `from` says which. */
export function routesFor(
  cfg: Config,
  role: string,
  tier: Tier,
  available: (h: HarnessName) => boolean,
  override?: string | null,
): { routes: Route[]; from: string } {
  if (override) return { routes: [parseRoute(override)], from: "the ticket" };
  const r = cfg.routes ?? {};
  if (r[role]?.length) return { routes: r[role].map(parseRoute), from: `routes.${role}` };
  if (r["*"]?.length) return { routes: r["*"].map(parseRoute), from: "routes.*" };
  return { routes: [legacyRoute(cfg, tier, available)], from: `harness ${cfg.harness}` };
}

/** What an advisor is asked: a role's configurations for a run, best first, and the ticket it's for. */
export type RouteQuestion = {
  db: Db;
  cfg: Config;
  /** Radar's home, for an advisor that reads files there (the plugins module: a ticket's skills). */
  home?: Home;
  role: string;
  /** The stage the run is (src/tasks/stages.ts), when the asker knows it. */
  stage?: string;
  ticket: { id: string; title: string; labels: string[]; repo: string | null };
  routes: Route[];
  /** Why a configuration can't start this run now (a layer switched off, its harness missing, its connection held),
   *  or null: the same check the pick makes, so an advisor can pass over what wouldn't run. */
  blocked?: (r: Route) => string | null;
};
/** An advisor's answer: the configurations to try instead, best first, and why, in a line. `tag`: what the advisor
 *  needs to find this run again (an experiment's arm), kept on the run's `route_advised` event. */
export type RouteAdvice = {
  routes: Route[];
  note: string;
  tag?: Record<string, unknown>;
  /** A version of the role to start the run as (src/roles/roles.ts variants): an experiment's challenger. */
  variant?: string;
  /** The probability this advice had of coming out as it did, when the advisor drew at random (an experiment's arm),
   *  or null when it drew but can't say; left out, it was certain. Kept on the run's routing decision. */
  p?: number | null;
  /** The advisor's estimate of each configuration's chance of doing the work, by configuration, where it has one. */
  estimates?: Record<string, number>;
};
/** Modules that suggest which configuration a run tries first (src/lib/modules.ts): to try a challenger on some work,
 *  or to apply what measuring found. An advisor only reorders or adds: what it suggests still runs only if every layer
 *  is switched on and its connection isn't held, and a ticket that names its own model is never advised. The first
 *  advisor with an answer decides. */
export const ROUTE_ADVISORS = point<{ id: string; advise: (q: RouteQuestion) => RouteAdvice | null }>("route-advisors");

/** The routes to try for a run: the first advisor's, with which one and why, else the ones given. An advisor that
 *  throws is passed over. */
/** Which advisor chose a run's configuration, why, and its tag. */
export type RouteAdvised = Omit<RouteAdvice, "routes"> & { by: string };

export function advise(q: RouteQuestion): { routes: Route[]; advice: RouteAdvised | null } {
  for (const a of ROUTE_ADVISORS.list()) {
    let got: RouteAdvice | null = null;
    try {
      got = a.advise(q);
    } catch {
      continue;
    }
    if (got?.routes.length) {
      const { routes, ...rest } = got;
      return { routes, advice: { by: a.id, ...rest } };
    }
  }
  return { routes: q.routes, advice: null };
}

export type Picked = { route: Route; account: string; index: number; skipped: { route: string; why: string }[] };

/** A routing decision as the event log keeps it (`route_chosen`, one per run started): every configuration it
 *  considered, in order, each with the estimate an advisor gave it and why it was passed over; the one picked; and the
 *  probability it had of being picked (1 when nothing was drawn at random, null when an advisor drew but can't say).
 *  What off-policy estimates of another way of choosing are computed from (docs/plans/matching.md). */
export type RouteChoice = {
  role: string;
  stage: string | null;
  /** Where the list came from: `routes.<role>`, `routes.*`, the ticket, the `harness` setting. */
  from: string;
  candidates: { route: string; estimate?: number; skipped?: string }[];
  route: string;
  p: number | null;
  /** The advisor that ordered the list, if one did. */
  by: string | null;
};

/** The decision behind a pick from `routes` (in the order tried), with the advice that ordered them. */
export function routeChoice(
  o: { role: string; stage?: string | null; from: string },
  routes: Route[],
  picked: { route: Route; skipped: { route: string; why: string }[] },
  advice: RouteAdvised | null,
): RouteChoice {
  const why = new Map(picked.skipped.map((s) => [s.route, s.why]));
  return {
    role: o.role,
    stage: o.stage ?? null,
    from: o.from,
    candidates: routes.map((r) => {
      const text = routeText(r);
      const estimate = advice?.estimates?.[text];
      const skipped = why.get(text);
      return { route: text, ...(estimate !== undefined ? { estimate } : {}), ...(skipped ? { skipped } : {}) };
    }),
    route: routeText(picked.route),
    p: advice ? (advice.p === undefined ? 1 : advice.p) : 1,
    by: advice?.by ?? null,
  };
}

/** The first configuration that can run now. `blocked` says why one can't (a layer switched off, a harness not
 *  installed, its connection held or over a cap), or null. */
export function pickRoute(
  routes: Route[],
  o: {
    available: (h: HarnessName) => boolean;
    /** Why the configuration's connection, or its model there, can't start work now (routeHold), or null. */
    held: (account: string, route: Route) => string | null;
    blocked?: (r: Route) => string | null;
  },
): Picked | { route: null; skipped: { route: string; why: string }[] } {
  const skipped: { route: string; why: string }[] = [];
  for (const [index, route] of routes.entries()) {
    if (!o.available(route.harness)) {
      skipped.push({ route: routeText(route), why: `${harnessLabel(route.harness)} isn't installed` });
      continue;
    }
    const off = o.blocked?.(route) ?? null;
    if (off) {
      skipped.push({ route: routeText(route), why: off });
      continue;
    }
    const account = accountOf(route);
    const why = o.held(account, route);
    if (why) {
      skipped.push({ route: routeText(route), why });
      continue;
    }
    return { route, account, index, skipped };
  }
  return { route: null, skipped };
}
