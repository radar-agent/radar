// The Models page and `radar models`: the four layers as a tree you switch on and off (harness, connection, model,
// effort), what each connection has spent against its caps, a scorecard per model from Radar's own runs, and who runs
// what (each role's configurations, best first, and whether each can run now). Shared by the UI, the CLI and the
// lead's briefing.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Db, event } from "../data/db.ts";
import { firstReviewsByRoute, spentSince, topRoutesByCost, usageByConfig } from "../data/queries/harness.ts";
import { type Config, loadConfig, patchConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { listLayered } from "../lib/layers.ts";
import { local, localZone, nowMs } from "../lib/time.ts";
import { listMachines, nodeModels } from "../machines/machines.ts";
import { loadRole } from "../roles/roles.ts";
import { listSecrets } from "../secrets/vault.ts";
import { applyCatalog, type BudgetState, budgetHold, budgetsOf, type CatalogOp, layerOff, pickByDefault, trainsFor } from "./catalog.ts";
import type { DataUse } from "./data-use.ts";
import type { Supports } from "./harness.ts";
import { agentsFailing, routeHold } from "./holds.ts";
import { connectionEnv, harnessByName } from "./index.ts";
import type { ConnectionStatus, Discovery, Offer } from "./offers.ts";
import { piOpenRouterPrivate, setPiOpenRouterPrivate } from "./offers.ts";
import { dataUse, discover, harnessLabel, modelInfo, installed as onPath, vetoWarning } from "./registry.ts";
import { accountOf, type EffortLevel, harnessModel, legacyRoute, modelKey, parseRoute, type Route, routeText } from "./routes.ts";

/** Roles as people think of them. A role not listed here (one of yours) lands in "Other". */
export const ROLE_GROUPS: { name: string; about: string; roles: string[] }[] = [
  { name: "Talking with you", about: "The lead you work with, and the first-run interview.", roles: ["lead", "interviewer", "assistant"] },
  { name: "Building", about: "Workers that write code on tickets and take PRs through review.", roles: ["coder", "shepherd"] },
  {
    name: "Reviewing",
    about: "The review gate's reviewers and verifier, PR reviews, and step-backs.",
    roles: ["code-reviewer", "verifier", "pr-reviewer", "reviewer", "stepback"],
  },
  {
    name: "Research and writing",
    about: "Questions with sources, numbers, and writing in a voice.",
    roles: ["researcher", "analyst", "writer"],
  },
  {
    name: "Background",
    about: "Reading meetings, triaging messages from your services, learning rules from your edits, describing voices.",
    roles: ["ingester", "triager", "consolidator", "voice-analyst"],
  },
];

/** A model's record from Radar's own runs (30 days): what it costs and how fast it is here, and how its code fared. */
export type Scorecard = { runs: number; usd: number; avgUsd: number; avgSec: number; reviewed: number; passedFirst: number };

export type ModelNode = {
  route: string;
  model: string;
  enabled: boolean;
  explicit: boolean | null;
  added: boolean;
  efforts: { level: EffortLevel; enabled: boolean }[];
  cost: Offer["cost"];
  context: number | null;
  custom: boolean;
  notes: string;
  tags: string[];
  stats: Scorecard | null;
  /** Whether its provider may train on what it's sent, with the person's check counted (src/harness/data-use.ts). */
  data: DataUse;
  /** Its own usage limit's hold on this connection (the connection's other models still run), or null. */
  held: { until: number; why: string; kind: string } | null;
};
export type ConnectionNode = Omit<ConnectionStatus, "models"> & {
  /** How many models it lists. */
  listed: number;
  enabled: boolean;
  mode: "all" | "pick";
  budgets: BudgetState[];
  notes: string;
  held: { until: number; why: string; kind: string } | null;
  spentToday: number;
  spentMonth: number;
  models: ModelNode[];
  /** The connection's own answer (before any model's), and whether the person has checked it doesn't train. */
  data: DataUse;
  checked: boolean;
  /** The worker machines it's on when only they have it (a server they run), reachable ones first; null: this one's. */
  machines: string[] | null;
};
/** `supports`: what the harness can do (src/harness/harness.ts). `warning`: why choosing it deserves a second look
 *  (no hard veto on tool calls), or null. */
export type HarnessNode = {
  name: string;
  label: string;
  supports: Supports | null;
  notes: string[];
  warning: string | null;
  installed: boolean;
  ready: boolean;
  detail: string;
  version?: string;
  enabled: boolean;
  connections: ConnectionNode[];
};

export type RouteState = {
  route: string;
  harness: string;
  model: string | null;
  account: string;
  /** ok: can run now; off: a layer is switched off; held: its connection hit a limit; capped: over a cap set to hold;
   *  missing: this machine doesn't offer it; not-installed: its harness isn't. */
  state: "ok" | "off" | "held" | "capped" | "missing" | "not-installed";
  why: string | null;
  data: DataUse;
  /** Runs, but worth a second look: a harness without a hard veto on a role that changes things. */
  warning: string | null;
  offer: Offer | null;
  stats: Scorecard | null;
};
export type RoleView = { name: string; description: string; tier: "frontier" | "small"; own: boolean; from: string; routes: RouteState[] };
export type ModelsView = {
  discovery: Discovery;
  tree: HarnessNode[];
  legacy: { active: boolean; harness: string; models: Config["models"]; frontier: string; small: string };
  defaults: RouteState[];
  groups: { name: string; about: string; roles: RoleView[] }[];
  /** Every hold now: a connection's (model null), or one model's own on its connection. */
  holds: { account: string; model: string | null; until: number; why: string; kind: string }[];
  usage: { route: string; runs: number; usd: number }[];
  /** The person's "never use models that may train on my code" switch, and whether pi asks OpenRouter for providers
   *  that don't train. */
  privacy: { noTraining: boolean; openRouterRouting: boolean };
};

/** Each model's scorecard over the last 30 days, keyed harness/connection/model. */
export function scorecards(db: Db, now = nowMs()): Map<string, Scorecard> {
  const since = now - 30 * 86_400_000;
  const out = new Map<string, Scorecard>();
  for (const r of usageByConfig(db, since))
    out.set(r.config, {
      runs: r.runs,
      usd: r.usd,
      avgUsd: r.runs ? r.usd / r.runs : 0,
      avgSec: Math.round((r.ms ?? 0) / 1000),
      reviewed: 0,
      passedFirst: 0,
    });
  // How the code it wrote fared at the review gate: tickets whose first review passed, by the model of their first run.
  for (const r of firstReviewsByRoute(db, since)) {
    let key: string;
    try {
      const p = parseRoute(r.route);
      key = p.connection && p.model ? modelKey(p) : r.route;
    } catch {
      continue;
    }
    const s = out.get(key) ?? { runs: 0, usd: 0, avgUsd: 0, avgSec: 0, reviewed: 0, passedFirst: 0 };
    s.reviewed += r.reviewed;
    s.passedFirst += r.passed ?? 0;
    out.set(key, s);
  }
  return out;
}

function stateOf(db: Db, cfg: Config, d: Discovery, r: Route, stats: Map<string, Scorecard>, now: number, writes = true): RouteState {
  const text = routeText(r);
  const account = accountOf(r);
  const key = r.connection && r.model ? modelKey(r) : null;
  const offer = key ? (d.offers.find((o) => o.route === key) ?? null) : null;
  const base = {
    route: text,
    harness: r.harness,
    model: r.model,
    account,
    offer,
    stats: key ? (stats.get(key) ?? null) : null,
    warning: vetoWarning(r.harness, writes),
    data: trainsFor(cfg, r, dataUse(r, offer?.custom ?? false)),
  };
  const h = d.harnesses.find((x) => x.name === r.harness);
  if (!h?.installed) return { ...base, state: "not-installed", why: `${harnessLabel(r.harness)} isn't installed` };
  const off = layerOff(cfg, r, { custom: offer?.custom, supported: offer?.efforts ?? null });
  if (off) return { ...base, state: "off", why: off };
  const held = routeHold(db, now, r);
  if (held)
    return {
      ...base,
      state: "held",
      why: `${held.kind === "limit" ? (held.model ? "the model's own usage limit" : "a usage limit") : held.kind === "login" ? "not logged in" : "dying at start"}, until ${local(held.until)}`,
    };
  const cap = budgetHold(db, cfg, account, now);
  if (cap) return { ...base, state: "capped", why: `${cap.why}, until ${local(cap.until)}` };
  const conn = h.connections.find((x) => x.key === account);
  if (r.connection && conn && !conn.ready) return { ...base, state: "missing", why: conn.why ?? "not set up" };
  if (key && !offer) return { ...base, state: "missing", why: `${account} doesn't offer ${r.model}` };
  return { ...base, state: "ok", why: null };
}

const roleNames = (home: Home) => [
  ...new Set([...ROLE_GROUPS.flatMap((g) => g.roles), ...listLayered(home, "roles", { ext: ".md" }).map((f) => f.name)]),
];

/** Model ids you added by hand, by connection: offered even when a connection's listing doesn't show them. */
function addedModels(cfg: Config): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(cfg.catalog?.models ?? {})) {
    if (!v.added) continue;
    const r = parseRoute(k);
    (out[accountOf(r)] ??= []).push(r.model as string);
  }
  return out;
}

export function modelsView(c: { db: Db; home: Home; cfg: Config }, o: { refresh?: boolean } = {}): ModelsView {
  const cat = c.cfg.catalog ?? {};
  const { d, on: nodesOf } = withNodeServers(
    discover({ refresh: o.refresh, secrets: listSecrets(c.db).map((s) => s.name), extraModels: addedModels(c.cfg) }),
    c.db,
  );
  const now = nowMs();
  const stats = scorecards(c.db, now);
  const installed = (n: string) => d.harnesses.find((h) => h.name === n)?.installed ?? false;
  const day = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(localZone(now)).startOfDay();
  const spent = (key: string, since: number) => spentSince(c.db, key, since);

  // The tree you switch.
  const tree: HarnessNode[] = d.harnesses.map((h) => ({
    name: h.name,
    label: h.label ?? h.name,
    supports: h.supports ?? null,
    notes: h.notes ?? [],
    warning: vetoWarning(h.name, true),
    installed: h.installed,
    ready: h.ready,
    detail: h.detail,
    version: h.version,
    enabled: cat.harnesses?.[h.name]?.enabled !== false,
    connections: h.connections.map((cn) => {
      const set = cat.connections?.[cn.key] ?? {};
      const mode = set.models ?? (pickByDefault(h.name, cn.id, cn.custom) ? "pick" : "all");
      const held = agentsFailing(c.db, now, cn.key);
      const cap = budgetHold(c.db, c.cfg, cn.key, now);
      // A model's own switch, apart from its harness's and connection's (those show on their own rows).
      const only = {
        ...c.cfg,
        catalog: { ...cat, harnesses: {}, connections: { ...cat.connections, [cn.key]: { ...set, enabled: true } } },
      };
      const models: ModelNode[] = d.offers
        .filter((x) => x.connectionKey === cn.key)
        .map((x) => {
          const ms = cat.models?.[x.route] ?? {};
          const own = held ? null : agentsFailing(c.db, now, cn.key, x.model);
          return {
            route: x.route,
            model: x.model,
            explicit: ms.enabled ?? null,
            added: Boolean(ms.added),
            enabled: layerOff(only, parseRoute(x.route), { custom: x.custom }) === null,
            efforts: x.efforts.map((level) => ({ level, enabled: ms.efforts?.[level] !== false })),
            cost: x.cost,
            context: x.context,
            custom: x.custom,
            notes: ms.notes ?? "",
            tags: ms.tags ?? [],
            stats: stats.get(x.route) ?? null,
            data: trainsFor(c.cfg, parseRoute(x.route), dataUse(parseRoute(x.route), x.custom)),
            held: own ? { until: own.until, why: own.why, kind: own.kind } : null,
          };
        })
        .sort(
          (a, b) =>
            Number(b.enabled) - Number(a.enabled) ||
            (b.stats?.runs ?? 0) - (a.stats?.runs ?? 0) ||
            (a.cost?.output ?? 0) - (b.cost?.output ?? 0),
        );
      return {
        ...cn,
        listed: cn.models,
        machines: nodesOf.get(cn.key) ?? null,
        enabled: set.enabled !== false,
        mode,
        budgets: budgetsOf(c.db, c.cfg, cn.key, now),
        notes: set.notes ?? "",
        held: held
          ? { until: held.until, why: held.why, kind: held.kind }
          : cap
            ? { until: cap.until, why: cap.why, kind: "budget" }
            : null,
        spentToday: spent(cn.key, day.epochMilliseconds),
        spentMonth: spent(cn.key, day.with({ day: 1 }).epochMilliseconds),
        models,
        data: dataUse({ harness: h.name, connection: cn.id, model: null, effort: null }, cn.custom),
        checked: set.checked === true,
      };
    }),
  }));

  // Who runs what.
  const routes = c.cfg.routes ?? {};
  const star = routes["*"]?.map(parseRoute);
  const view = (name: string): RoleView | null => {
    let role: ReturnType<typeof loadRole>;
    try {
      role = loadRole(c.home, name);
    } catch {
      return null;
    }
    const own = routes[name]?.map(parseRoute);
    const list = own ?? star ?? [legacyRoute(c.cfg, role.tier, installed)];
    const writes = !role.readOnly && role.tools.some((t) => t === "write" || t === "edit" || t === "bash");
    return {
      name,
      description: role.description,
      tier: role.tier,
      own: Boolean(own),
      from: own ? "its own" : star ? "default" : `harness ${c.cfg.harness}`,
      routes: list.map((r) => stateOf(c.db, c.cfg, d, r, stats, now, writes)),
    };
  };
  const all = roleNames(c.home);
  const grouped = new Set(ROLE_GROUPS.flatMap((g) => g.roles));
  const groups = [
    ...ROLE_GROUPS,
    { name: "Your roles", about: "Roles of your own (the Roles page).", roles: all.filter((r) => !grouped.has(r)) },
  ]
    .map((g) => ({ name: g.name, about: g.about, roles: g.roles.map(view).filter((x): x is RoleView => x !== null) }))
    .filter((g) => g.roles.length);
  const holds = tree.flatMap((h) =>
    h.connections.flatMap((cn): ModelsView["holds"] =>
      cn.held
        ? [{ account: cn.key, model: null, ...cn.held }]
        : cn.models.flatMap((m) => (m.held ? [{ account: cn.key, model: m.model, ...m.held }] : [])),
    ),
  );
  const usage = topRoutesByCost(c.db, now - 7 * 86_400_000);
  const lr = (tier: "frontier" | "small") => routeText(legacyRoute(c.cfg, tier, installed));
  return {
    discovery: d,
    tree,
    legacy: {
      active: !Object.keys(routes).length,
      harness: c.cfg.harness,
      models: c.cfg.models,
      frontier: lr("frontier"),
      small: lr("small"),
    },
    defaults: (star ?? [legacyRoute(c.cfg, "frontier", installed)]).map((r) => stateOf(c.db, c.cfg, d, r, stats, now)),
    groups,
    holds,
    usage,
    privacy: { noTraining: cat.privacy?.noTraining === true, openRouterRouting: piOpenRouterPrivate() },
  };
}

/** What a change to the catalog does beyond config.json: the privacy switch also turns pi's no-training routing for
 *  OpenRouter on or off (pi's models.json), so OpenRouter itself only picks providers that don't train. */
export function afterCatalog(ops: CatalogOp[]): void {
  for (const op of ops) if (op.op === "privacy" && onPath("pi")) setPiOpenRouterPrivate(op.noTraining);
}

/** What the lead reads about models: the configurations you've switched on, what each costs and how it has done here,
 *  your notes on it, and which connections are held. One line per model; one only a worker machine has says where. */
export function modelsBrief(c: { db: Db; home: Home; cfg: Config }): string {
  const v = modelsView(c);
  const on = v.tree.flatMap((h) =>
    h.enabled && h.installed
      ? h.connections.filter((cn) => cn.enabled && cn.ready).flatMap((cn) => cn.models.filter((m) => m.enabled).map((m) => ({ cn, m })))
      : [],
  );
  const price = (m: ModelNode) =>
    m.custom ? "free (your server)" : m.cost ? `$${m.cost.input}/$${m.cost.output} per M tokens in/out` : "on the subscription";
  const trains = (m: ModelNode) =>
    m.data.trains === "no"
      ? "not trained on"
      : m.data.trains === "may"
        ? "MAY TRAIN on what it's sent"
        : m.data.trains === "setting"
          ? "trains only if the person's account allows it"
          : "training terms unknown";
  const lines = on.slice(0, 25).map(({ cn, m }) => {
    const efforts = m.efforts.filter((e) => e.enabled).map((e) => e.level);
    const where = cn.machines
      ? `; only on the worker machine${cn.machines.length > 1 ? "s" : ""} ${cn.machines.join(", ")} (work on it runs there)`
      : "";
    const held = cn.held ?? m.held;
    return `  - ${m.route}${held ? ` (HELD until ${local(held.until)})` : ""}: ${price(m)}${where}; ${trains(m)}${efforts.length ? `; effort ${efforts.join("/")}` : ""}${recordOf(m.stats)}${m.tags.length ? `; tags: ${m.tags.join(", ")}` : ""}${m.notes ? `; the person's note: ${m.notes}` : ""}`;
  });
  // Roles not starting on their first configuration (a hold, a cap, a switch): where their work goes now.
  const moved = v.groups.flatMap((g) => g.roles).filter((r) => r.routes[0]?.state !== "ok");
  return [
    `Configurations switched on (${on.length}${on.length > 25 ? ", the first 25" : ""}; write them harness/connection/model[@effort]):`,
    ...lines,
    moved.length
      ? `Roles not on their first configuration now (radar models route <role> shows any role's list):\n${moved.map((r) => `  - ${roleRouteLine(r)}`).join("\n")}`
      : "Every role starts on its first configuration (radar models route <role> shows its list).",
    v.privacy.noTraining
      ? "The person has chosen never to use models that may train on what they're sent: those above all run under that rule."
      : "When choosing, prefer models that aren't trained on what they're sent; never route the person's code to one marked MAY TRAIN without asking.",
  ].join("\n");
}

/** A role's configurations, best first, with why one can't start now, and the one its work starts on now (the first
 *  that can, as the Models page shows). */
export function roleRouteLine(r: RoleView): string {
  const from = r.from === "its own" ? "its own list" : r.from === "default" ? "the * list" : r.from;
  const now = r.routes.find((x) => x.state === "ok");
  const list = r.routes.map((x) => (x.state === "ok" ? x.route : `${x.route} (${x.state}: ${x.why})`)).join(" → ");
  return `${r.name} (${from}): ${list}; starts on ${now ? now.route : "nothing now (it waits)"}`;
}

const recordOf = (s: Scorecard | null) =>
  s?.runs
    ? `; here: ${s.runs} runs, ~$${s.avgUsd.toFixed(2)} and ${s.avgSec}s each${s.reviewed ? `, ${Math.round((100 * s.passedFirst) / s.reviewed)}% of ${s.reviewed} passed review first time` : ""}`
    : "; no runs here yet";

/** This machine's discovery plus the servers only worker machines run, from what each last reported (`nodeModels`).
 *  `on`: the worker machines with each such connection, reachable ones first. A connection this machine has itself
 *  stays its own. */
export function withNodeServers(d: Discovery, db: Db): { d: Discovery; on: Map<string, string[]> } {
  const models = new Map<string, Set<string>>();
  const on = new Map<string, string[]>();
  const here = new Set(d.harnesses.flatMap((h) => h.connections.map((cn) => cn.key)));
  for (const m of listMachines(db).sort((a, b) => Number(b.online) - Number(a.online)))
    if (m.kind === "node" && !m.refused)
      for (const route of nodeModels(m)) {
        const r = parseRoute(route);
        const key = accountOf(r);
        if (here.has(key) || !r.model) continue;
        models.set(key, (models.get(key) ?? new Set()).add(r.model));
        const name = m.online ? m.name : `${m.name} (offline)`;
        if (!on.get(key)?.includes(name)) on.set(key, [...(on.get(key) ?? []), name]);
      }
  if (!models.size) return { d, on };
  const harnesses = d.harnesses.map((h) => {
    const extra = [...models]
      .filter(([key]) => key.startsWith(`${h.name}/`))
      .map(([key, ms]): ConnectionStatus => {
        const id = key.slice(h.name.length + 1);
        return {
          key,
          harness: h.name,
          id,
          name: `${id} on ${(on.get(key) ?? []).join(", ")}`,
          auth: "server",
          ready: true,
          why: null,
          custom: true,
          models: ms.size,
        };
      });
    return extra.length ? { ...h, connections: [...h.connections, ...extra] } : h;
  });
  const offers: Offer[] = [...models].flatMap(([key, ms]) => {
    const [harness = "", connection = ""] = [key.slice(0, key.indexOf("/")), key.slice(key.indexOf("/") + 1)];
    return [...ms].map((model) => ({
      route: `${key}/${model}`,
      harness,
      connectionKey: key,
      connection,
      provider: connection,
      model,
      context: null,
      maxOut: null,
      thinking: null,
      images: null,
      efforts: [],
      cost: { input: 0, output: 0 },
      custom: true,
    }));
  });
  return { d: { ...d, harnesses, offers: [...d.offers, ...offers] }, on };
}

export type TestResult = { ok: boolean; route: string; ms: number; usd: number; toolCall: boolean; text: string; error: string | null };

/** Proves a configuration can do Radar's work: one small task that needs a tool call (read a file, report the word in
 *  it). Costs a fraction of a cent on a hosted model, nothing on a local one. */
export function testRoute(c: { db: Db; home: Home; cfg: Config }, route: string): TestResult {
  const r = parseRoute(route);
  const h = harnessByName(c.cfg, r.harness);
  if (!h.available())
    return { ok: false, route, ms: 0, usd: 0, toolCall: false, text: "", error: `${harnessLabel(r.harness)} isn't installed` };
  // A test starts an agent, so a switched-off configuration isn't tested.
  const info = modelInfo(r);
  const off = layerOff(c.cfg, r, { custom: info.custom, supported: info.efforts });
  if (off) return { ok: false, route, ms: 0, usd: 0, toolCall: false, text: "", error: `not tested: ${off}` };
  const dir = mkdtempSync(join(tmpdir(), "radar-model-test-"));
  const word = `radar-${randomBytes(3).toString("hex")}`;
  writeFileSync(join(dir, "check.txt"), `The word is ${word}.\n`);
  try {
    let env: Record<string, string>;
    try {
      env = { RADAR_HOME: c.home.root, ...connectionEnv(c, r) };
    } catch (e) {
      return { ok: false, route, ms: 0, usd: 0, toolCall: false, text: "", error: (e as Error).message };
    }
    const res = h.runHeadless({
      role: "researcher",
      system: "You are checking that your tools work. Use the read tool; don't guess.",
      prompt: "Read the file check.txt in the current directory and reply with only the word it gives, nothing else.",
      cwd: dir,
      tools: ["read"],
      tier: "small",
      model: harnessModel(r),
      connection: r.connection,
      ...(r.effort ? { effort: r.effort } : {}),
      ticket: null,
      timeoutMs: 180_000,
      env,
    });
    const toolCall = res.text.includes(word);
    return {
      ok: res.ok && toolCall,
      route,
      ms: res.ms,
      usd: res.usage.costUsd,
      toolCall,
      text: res.text.slice(0, 300),
      error: res.ok
        ? toolCall
          ? null
          : "it answered without reading the file: tool calling doesn't work with this model or server"
        : (res.error ?? "the run failed"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Applies changes to the catalog (switches, picks, notes, caps, privacy) to config, as `radar models` and the Models
 *  page make them, and records them. */
export function changeCatalog(c: { db: Db; home: Home; actor: string }, ops: CatalogOp[]): void {
  const next = applyCatalog(loadConfig(c.home).catalog, ops);
  const { changes } = patchConfig(c.home, { catalog: next });
  afterCatalog(ops);
  if (Object.keys(changes).length) event(c.db, c.actor, "config_updated", null, { changes: { catalog: ["…", ops] } });
}

/** Sets a role's configurations, best first (`*`: every role not named), or with null goes back to the default; as
 *  `radar models route` does. Returns every role's routes after. */
export function setRoleRoutes(
  c: { db: Db; home: Home; cfg: Config; actor: string },
  role: string,
  routes: string[] | null,
): Record<string, string[]> {
  const cur = { ...(c.cfg.routes ?? {}) };
  if (routes === null) delete cur[role];
  else cur[role] = routes.map((r) => routeText(parseRoute(r)));
  const { changes } = patchConfig(c.home, { routes: cur });
  if (Object.keys(changes).length) event(c.db, c.actor, "config_updated", null, { changes });
  return cur;
}
