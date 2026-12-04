// The config sections other folders interpret, in the shape config.json must have: lib/config.ts checks a file
// against these when it loads, so they can't live above it. A configuration (`harness/connection/model@effort`, read
// by src/harness/routes.ts), the catalog (switches and spending caps, src/harness/catalog.ts) and a forge host
// (src/forge/hosts.ts). Each of those modules re-exports what it owns from here; only the shapes and checks are here.
import type { HarnessName } from "./config.ts";
import { EFFORT_LEVELS, type EffortLevel } from "./effort.ts";

// --------------------------------------------------------------------------------------------- configurations
export type Route = { harness: HarnessName; connection: string | null; model: string | null; effort: EffortLevel | null };

export class RouteError extends Error {
  override name = "RouteError";
}

/** Parses a configuration, in today's form or an older one. */
export function parseRoute(s: string): Route {
  const text = s.trim();
  // Older forms: claude:opus, pi:provider/model, claude, pi.
  const old = /^(claude|pi)(?::(.+))?$/.exec(text);
  if (old) {
    const rest = old[2]?.trim() || null;
    if (old[1] === "claude") return { harness: "claude", connection: rest ? "subscription" : null, model: rest, effort: null };
    if (rest && !rest.includes("/"))
      throw new RouteError(`pi:${rest}: name the connection too, as pi/<connection>/<model> (radar models shows them)`);
    if (!rest) return { harness: "pi", connection: null, model: null, effort: null };
    const [conn, ...m] = rest.split("/");
    return { harness: "pi", connection: conn as string, model: m.join("/"), effort: null };
  }
  const m = /^([a-z][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)\/(.+?)(?:@([a-z]+))?$/.exec(text);
  if (!m)
    throw new RouteError(
      `${JSON.stringify(s)} isn't a configuration: write harness/connection/model, with @effort if you want one (e.g. claude/subscription/opus@high, pi/openrouter/deepseek/deepseek-v4-pro)`,
    );
  const effort = (m[4] ?? null) as EffortLevel | null;
  if (effort && !EFFORT_LEVELS.includes(effort)) throw new RouteError(`@${effort}: effort is one of ${EFFORT_LEVELS.join(", ")}`);
  return { harness: m[1] as HarnessName, connection: m[2] as string, model: m[3] as string, effort };
}

/** Throws a RouteError for a `routes` setting that won't parse. */
export function validateRoutes(routes: unknown): void {
  if (typeof routes !== "object" || routes === null || Array.isArray(routes))
    throw new RouteError('routes is an object: {"coder": ["claude/subscription/opus", "pi/openrouter/…"], "*": […]}');
  for (const [role, list] of Object.entries(routes)) {
    if (!/^(\*|[a-z][a-z0-9-]*)$/.test(role)) throw new RouteError(`routes: ${role} isn't a role name (or *)`);
    if (!Array.isArray(list) || !list.length) throw new RouteError(`routes.${role} is a non-empty list of configurations`);
    for (const s of list) {
      if (typeof s !== "string") throw new RouteError(`routes.${role}: each configuration is a string`);
      parseRoute(s);
    }
  }
}

// --------------------------------------------------------------------------------------------- the catalog
export type Budget = { window: "day" | "week" | "month"; usd: number; action: "warn" | "hold" };
/** `checked`: the person has checked this connection doesn't train on what it's sent (their account's setting is off,
 *  or they've read its terms), so a "setting" or "unknown" answer counts as "no". */
export type ConnectionSettings = { enabled?: boolean; models?: "all" | "pick"; budgets?: Budget[]; notes?: string; checked?: boolean };
/** `added`: a model id you typed in for a connection that doesn't list it (a new release, a private deployment). */
export type ModelSettings = {
  enabled?: boolean;
  efforts?: Partial<Record<EffortLevel, boolean>>;
  notes?: string;
  tags?: string[];
  added?: boolean;
};
export type CatalogSettings = {
  harnesses?: Record<string, { enabled?: boolean }>;
  connections?: Record<string, ConnectionSettings>;
  models?: Record<string, ModelSettings>;
  privacy?: { noTraining?: boolean };
};

export class CatalogError extends Error {
  override name = "CatalogError";
}

export function validateCatalog(c: unknown): void {
  if (c === undefined) return;
  if (typeof c !== "object" || c === null || Array.isArray(c))
    throw new CatalogError("catalog is an object with harnesses, connections and models");
  const cat = c as CatalogSettings;
  if (
    cat.privacy !== undefined &&
    (typeof cat.privacy !== "object" ||
      cat.privacy === null ||
      (cat.privacy.noTraining !== undefined && typeof cat.privacy.noTraining !== "boolean"))
  )
    throw new CatalogError('catalog.privacy is {"noTraining": true|false}');
  for (const [k, v] of Object.entries(cat.connections ?? {})) {
    if (!/^[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(k)) throw new CatalogError(`catalog.connections: ${k} isn't harness/connection`);
    if (v.checked !== undefined && typeof v.checked !== "boolean") throw new CatalogError(`${k}: checked is true or false`);
    if (v.models !== undefined && v.models !== "all" && v.models !== "pick") throw new CatalogError(`${k}: models is all or pick`);
    for (const b of v.budgets ?? []) {
      if (!["day", "week", "month"].includes(b.window)) throw new CatalogError(`${k}: a cap's window is day, week or month`);
      if (!(typeof b.usd === "number" && b.usd > 0)) throw new CatalogError(`${k}: a cap is a dollar amount above 0`);
      if (b.action !== "warn" && b.action !== "hold") throw new CatalogError(`${k}: a cap either warns or holds`);
    }
  }
  for (const [k, v] of Object.entries(cat.models ?? {})) {
    if (!/^[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9-]*\/.+$/.test(k)) throw new CatalogError(`catalog.models: ${k} isn't harness/connection/model`);
    for (const e of Object.keys(v.efforts ?? {}))
      if (!EFFORT_LEVELS.includes(e as EffortLevel)) throw new CatalogError(`${k}: ${e} isn't an effort level`);
  }
}

// --------------------------------------------------------------------------------------------- forge hosts
export const FORGE_KINDS = ["github", "forgejo", "gitea", "gitlab"] as const;
export type ForgeKind = (typeof FORGE_KINDS)[number];

/** A host you connected (config `forges`). */
export type ForgeHost = {
  host: string;
  kind: ForgeKind;
  /** Its web address, when it isn't https://<host> (another port, a path, or http on your own network). */
  url?: string;
  /** The vault name of its API token (a host whose adapter is reached by token: forgejo, gitea, gitlab). */
  secret?: string;
  /** On a host reached through a CLI's own login (GitHub's gh): which of its accounts to use. */
  user?: string;
  /** Only for repos of these owners (organisations, users, groups); without it, every repo on the host. */
  owners?: string[];
  /** The vault name of its webhook secret, once `radar forge hook` set one up (src/forge/hooks.ts). */
  hook?: string;
};

/** What's wrong with a forge entry's shape, or null. What its adapter needs too (a token, an account) is checked where
 *  the adapters are (src/forge/hosts.ts, forgeProblem). The kinds are the adapters' (test/forge-contract.test.ts). */
export function forgeProblem(f: unknown): string | null {
  const x = f as ForgeHost;
  if (!x || typeof x !== "object") return "each is {host, kind, …}";
  if (typeof x.host !== "string" || !/^[a-z0-9.-]+(:\d+)?$/i.test(x.host.trim()))
    return `host is a host name, with a port if it has one (git.example.com, git.home.lan:3000), not ${JSON.stringify(x.host)}: its web address goes in url`;
  if (!FORGE_KINDS.includes(x.kind)) return `kind is one of ${FORGE_KINDS.join(", ")}`;
  if (x.url !== undefined && (typeof x.url !== "string" || !/^https?:\/\/\S+$/.test(x.url))) return "url is http(s)://…";
  if (x.secret !== undefined && (typeof x.secret !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(x.secret)))
    return "secret is a vault name like FORGEJO_TOKEN";
  if (x.user !== undefined && typeof x.user !== "string") return "user is an account name";
  if (x.hook !== undefined && (typeof x.hook !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(x.hook)))
    return "hook is the vault name of its webhook secret";
  if (x.owners !== undefined && (!Array.isArray(x.owners) || !x.owners.every((o) => typeof o === "string" && o)))
    return "owners is a list of names";
  return null;
}
