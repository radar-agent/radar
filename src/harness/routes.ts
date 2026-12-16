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

/** What an advisor is asked: a role's configurations for a run, best first, as the advisors before it in the chain left
 *  them, and the ticket it's for. */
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
  /** The list as it reached the chain, before any advisor: the role's own (set by `advise`). */
  listed?: Route[];
  /** What the advisors before this one estimated of each configuration's chance of doing the work. */
  estimates?: Record<string, number>;
  /** The chance so far that the list came out as it did: 1 when nothing was drawn, null when a draw can't say. */
  p?: number | null;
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
  /** What the advisor keeps on the run's routing decision (`route_chosen`) to explain itself later. */
  log?: Record<string, unknown>;
};
/** Modules that suggest which configuration a run tries first (src/lib/modules.ts): to choose by measured ability, to
 *  try a challenger on some work, or to apply what measuring found. They run as a chain, lowest `order` first (100 when
 *  left out): each is given the list the one before left and may filter, reorder or add to it; an answer that adds
 *  back one an advisor before it dropped is passed over whole. What the chain leaves still runs only if every layer is switched on and its connection
 *  isn't held, and a ticket that names its own model is never advised. */
export const ROUTE_ADVISORS = point<{ id: string; order?: number; advise: (q: RouteQuestion) => RouteAdvice | null }>("route-advisors");

/** An advisor's step in the chain: what it said, and whether it `changed` the list. */
export type RouteAdvised = Omit<RouteAdvice, "routes"> & { by: string; changed: boolean };

/** The routes to try for a run, after every advisor in turn (an advisor that throws or answers nothing is passed over):
 *  each step that answered; `advice`, the last that acted on the run (changed the list, or tagged it or gave a version
 *  of its role); the chance of the list, the product of what each step drew; and every estimate given. */
export function advise(q: RouteQuestion): {
  routes: Route[];
  advice: RouteAdvised | null;
  steps: RouteAdvised[];
  p: number | null;
  estimates: Record<string, number>;
} {
  const chain = ROUTE_ADVISORS.list()
    .map((a, i) => ({ a, i }))
    .sort((x, y) => (x.a.order ?? 100) - (y.a.order ?? 100) || x.i - y.i)
    .map((x) => x.a);
  let routes = q.routes;
  let p: number | null = 1;
  let estimates: Record<string, number> = { ...(q.estimates ?? {}) };
  const dropped = new Set<string>();
  const steps: RouteAdvised[] = [];
  for (const a of chain) {
    let got: RouteAdvice | null = null;
    try {
      got = a.advise({ ...q, listed: q.routes, routes, estimates, p });
    } catch {
      continue;
    }
    const next = got?.routes ?? [];
    if (!got || !next.length || next.some((r) => dropped.has(routeText(r)))) continue;
    const kept = new Set(next.map(routeText));
    for (const r of routes) if (!kept.has(routeText(r))) dropped.add(routeText(r));
    const { routes: _, ...rest } = got;
    const changed = next.map(routeText).join("\n") !== routes.map(routeText).join("\n");
    steps.push({ by: a.id, ...rest, changed });
    if (got.p !== undefined) p = p === null || got.p === null ? null : p * got.p;
    if (got.estimates) estimates = { ...estimates, ...got.estimates };
    routes = next;
  }
  const advice = steps.findLast((s) => s.changed || s.tag || s.variant) ?? null;
  return { routes, advice, steps, p, estimates };
}

export type Picked = { route: Route; account: string; index: number; skipped: { route: string; why: string }[] };

/** A routing decision as the event log keeps it (`route_chosen`, one per run started): every configuration it
 *  considered, in order, each with the estimate an advisor gave it and why it was passed over; the one picked; and the
 *  probability it had of being picked (1 when nothing was drawn at random, null when an advisor drew but can't say: the
 *  product of each advisor's draw, as if independent). What off-policy estimates of another way of choosing are
 *  computed from (docs/plans/matching.md). */
export type RouteChoice = {
  role: string;
  stage: string | null;
  /** Where the list came from: `routes.<role>`, `routes.*`, the ticket, the `harness` setting. */
  from: string;
  candidates: { route: string; estimate?: number; skipped?: string }[];
  route: string;
  p: number | null;
  /** The last advisor that acted on the run, if one did. */
  by: string | null;
  /** Every advisor that answered, in the chain's order, with what it keeps to explain itself; absent when none did. */
  advisors?: {
    by: string;
    note: string;
    changed: boolean;
    p?: number | null;
    tag?: Record<string, unknown>;
    log?: Record<string, unknown>;
  }[];
};

/** The decision behind a pick from `routes` (in the order tried), with the advisors' chain that ordered them. */
export function routeChoice(
  o: { role: string; stage?: string | null; from: string },
  routes: Route[],
  picked: { route: Route; skipped: { route: string; why: string }[] },
  chain: Pick<ReturnType<typeof advise>, "advice" | "steps" | "p" | "estimates"> | null,
): RouteChoice {
  const why = new Map(picked.skipped.map((s) => [s.route, s.why]));
  return {
    role: o.role,
    stage: o.stage ?? null,
    from: o.from,
    candidates: routes.map((r) => {
      const text = routeText(r);
      const estimate = chain?.estimates[text];
      const skipped = why.get(text);
      return { route: text, ...(estimate !== undefined ? { estimate } : {}), ...(skipped ? { skipped } : {}) };
    }),
    route: routeText(picked.route),
    p: chain ? chain.p : 1,
    by: chain?.advice?.by ?? null,
    ...(chain?.steps.length
      ? {
          advisors: chain.steps.map((s) => ({
            by: s.by,
            note: s.note,
            changed: s.changed,
            ...(s.p !== undefined ? { p: s.p } : {}),
            ...(s.tag ? { tag: s.tag } : {}),
            ...(s.log ? { log: s.log } : {}),
          })),
        }
      : {}),
  };
}

/** Why a configuration can't run now (its harness not installed, a layer switched off, its connection or its model
 *  there held, over a cap), or null when it can. */
export function routeBlocker(o: {
  available: (h: HarnessName) => boolean;
  held: (account: string, route: Route) => string | null;
  blocked?: (r: Route) => string | null;
}): (r: Route) => string | null {
  return (route) => {
    if (!o.available(route.harness)) return `${harnessLabel(route.harness)} isn't installed`;
    return o.blocked?.(route) || o.held(accountOf(route), route) || null;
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
  const whyNot = routeBlocker(o);
  for (const [index, route] of routes.entries()) {
    const why = whyNot(route);
    if (why) {
      skipped.push({ route: routeText(route), why });
      continue;
    }
    return { route, account: accountOf(route), index, skipped };
  }
  return { route: null, skipped };
}
