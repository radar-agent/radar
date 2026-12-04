// Configurations: the four layers a worker runs on, and the ordered lists (routes) each role tries them in.
//
//   harness     the agent runtime: claude (Claude Code), pi, codex; each an adapter in src/harness/registry.ts
//   connection  how that harness reaches models and who pays: claude/subscription, claude/api, pi/openrouter,
//               pi/openai, pi/<a server you run>
//   model       the model itself: opus, fable; deepseek/deepseek-v4-pro on OpenRouter; qwen3-coder:30b on your server
//   effort      how hard it thinks: low…max on Claude Code, off…max on pi (per model); empty: the ticket's effort
//
// Written `harness/connection/model@effort`: `claude/subscription/opus@high`, `pi/openrouter/deepseek/deepseek-v4-pro`.
// The older forms still read: `claude:opus` is claude/subscription/opus, `pi:openrouter/x/y` is pi/openrouter/x/y, and
// `claude` or `pi` alone is that harness's own default.
//
// Each layer can be switched off (src/harness/catalog.ts); a configuration runs only when all four are on. A usage limit
// or a spending cap holds a connection: only the configurations on it, so work falls through to a role's next one.
import type { Config, HarnessName, Tier } from "../lib/config.ts";
import { parseRoute, type Route, RouteError, validateRoutes } from "../lib/config-sections.ts";
import { EFFORT_LEVELS, type EffortLevel } from "../lib/effort.ts";
import { modelFor } from "./harness.ts";
import { adapter, harnessLabel } from "./registry.ts";

// A configuration's grammar is checked when config.json loads, so it lives with the config (src/lib/config-sections.ts).
export { EFFORT_LEVELS, type EffortLevel, parseRoute, type Route, RouteError, validateRoutes };

export function routeText(r: Route): string {
  if (!r.connection || !r.model) return r.harness;
  return `${r.harness}/${r.connection}/${r.model}${r.effort ? `@${r.effort}` : ""}`;
}

/** The connection a configuration counts against: a limit or a spending cap on it holds only its configurations. */
export const accountOf = (r: Pick<Route, "harness" | "connection">) => `${r.harness}/${r.connection ?? "default"}`;
/** The model a configuration names, without its effort: what the model switches and scorecards are keyed by. */
export const modelKey = (r: Route) => `${r.harness}/${r.connection ?? "default"}/${r.model ?? "default"}`;
export { harnessModel } from "./registry.ts";

/** The legacy single-harness setting as a configuration: what ran before routes existed. `auto` is pi when installed. */
export function legacyRoute(cfg: Config, tier: Tier, available: (h: HarnessName) => boolean): Route {
  const harness: HarnessName = cfg.harness === "auto" ? (available("pi") ? "pi" : "claude") : cfg.harness;
  return adapter(harness).legacyRoute(modelFor(cfg, harness, tier));
}

/** A role's configurations, best first: the ticket's own when it names one, then the role's list, then `*`'s, else
 *  the legacy setting. `from` says which. */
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

export type Picked = { route: Route; account: string; index: number; skipped: { route: string; why: string }[] };

/** The first configuration that can run now. `blocked` says why one can't (a layer switched off, a harness not
 *  installed, its connection held or over a cap), or null. */
export function pickRoute(
  routes: Route[],
  o: { available: (h: HarnessName) => boolean; held: (account: string) => string | null; blocked?: (r: Route) => string | null },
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
    const why = o.held(account);
    if (why) {
      skipped.push({ route: routeText(route), why });
      continue;
    }
    return { route, account, index, skipped };
  }
  return { route: null, skipped };
}
