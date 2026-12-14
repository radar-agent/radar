// A plugin's skills where work runs: notes in an agent's prompt about the ones that can't be used here (SKILL_NOTES),
// a preference for configurations whose harness has the abilities a ticket's skills need (ROUTE_ADVISORS), work that
// uses a plugin with things to install kept on the machine they're installed on (PLACEMENT_RULES), and a line in the
// lead's briefing (BRIEFING).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ticketSkills } from "../context/compile.ts";
import type { Db } from "../data/db.ts";
import { hasAbility } from "../harness/registry.ts";
import type { RouteAdvice, RouteQuestion } from "../harness/routes.ts";
import { type Config, loadConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Machine } from "../machines/machines.ts";
import { nextStep } from "./advice.ts";
import { allChecks } from "./health.ts";
import { needsOf } from "./manifest.ts";
import { pluginsOf } from "./mcp.ts";
import { listPlugins, type Plugin } from "./plugins.ts";
import { skillOwner } from "./roles.ts";

const full = (c: { db: Db; home: Home; cfg?: Partial<Config> }) => ({
  db: c.db,
  home: c.home,
  cfg: c.cfg && typeof c.cfg.maxWorkers === "number" ? (c.cfg as Config) : loadConfig(c.home),
});

/** SKILL_NOTES: each plugin skill of the run that isn't ready here, or needs the person on a run without them. */
export function skillNotes(
  c: { db: Db; home: Home; cfg?: Partial<Config> },
  skills: string[],
  o: { attended: boolean; lead: boolean },
): string[] {
  const plugins = listPlugins(c.home);
  const owned = skills.map((s) => ({ s, own: skillOwner(plugins, s) })).filter((x) => x.own);
  if (!owned.length) return [];
  const checks = allChecks(full(c));
  const out: string[] = [];
  for (const { s, own } of owned) {
    if (!own) continue;
    const pc = checks.find((x) => x.plugin === own.plugin.name);
    const sc = pc?.skills.find((x) => x.name === s);
    if (!pc || !sc) continue;
    if (sc.attended && !o.attended) {
      out.push(
        `${s} needs the person there, and this run is unattended: don't use it; hand back saying the work needs it, run where the person is.`,
      );
      continue;
    }
    if (sc.status === "ready") continue;
    const missing = [...pc.findings, ...sc.findings].filter((f) => f.status !== "ready").map((f) => f.what);
    const fix = nextStep(pc) ?? `radar plugin check ${pc.plugin}`;
    out.push(
      `${s} can't run here yet (${[...new Set(missing)].join("; ")}). ${
        o.lead
          ? `Fix it: ${fix}; what's marked "you" is the person's, so ask them with the exact command.`
          : `Don't work around it: hand back saying what's missing, with the fix (${fix}).`
      }`,
    );
  }
  return out;
}

/** The abilities the skills a ticket names need of its harness. */
function abilitiesFor(home: Home, labels: string[]): { skill: string; abilities: string[] }[] {
  const plugins = listPlugins(home);
  return ticketSkills({ labels }).flatMap((s) => {
    const own = skillOwner(plugins, s);
    const need = own ? (needsOf(own.plugin.manifest.radar, own.local).harness ?? []) : [];
    return need.length ? [{ skill: s, abilities: need }] : [];
  });
}

/** ROUTE_ADVISORS: when a ticket's skills need abilities (artifacts, web…), the configurations whose harness has them
 *  first; the rest stay after, in their order. No answer when the order already fits. */
export function adviseRoutes(home: Home, q: RouteQuestion): RouteAdvice | null {
  const needs = abilitiesFor(home, q.ticket.labels);
  if (!needs.length) return null;
  const interactive = q.cfg.workerMode === "interactive";
  const fits = (h: string) => needs.every((n) => n.abilities.every((a) => hasAbility(h, a as never, { interactive })));
  const good = q.routes.filter((r) => fits(r.harness));
  if (!good.length || good[0] === q.routes[0]) return null;
  return {
    routes: [...good, ...q.routes.filter((r) => !fits(r.harness))],
    note: `${needs.map((n) => `${n.skill} needs ${n.abilities.join(", ")}`).join("; ")}: configurations whose harness has ${needs.length === 1 && needs[0]?.abilities.length === 1 ? "it" : "them"} first`,
  };
}

/** A plugin has something installed on the machine it was set up on: packages, setup, programs, commands or a local
 *  server. Its skills can't run on a worker machine, which builds none of that. */
function installsHere(p: Plugin): boolean {
  const r = p.manifest.radar;
  return Boolean(
    r.programs?.length ||
      r.setup?.length ||
      r.compatibility?.runtimes ||
      Object.values(r.skills ?? {}).some((s) => s.programs?.length || s.setup?.length) ||
      p.bin.length ||
      p.servers.some((s) => typeof s.def.command === "string") ||
      existsSync(join(p.root, "package.json")) ||
      existsSync(join(p.root, "pyproject.toml")),
  );
}

/** PLACEMENT_RULES: work that uses a plugin with things installed runs on this machine (the hub) only. */
export function placement(home: Home, t: { labels: string[]; role?: string | null }, m: Machine): string | null {
  if (m.kind === "local") return null;
  const plugins = listPlugins(home);
  const used = new Map<string, Plugin>();
  for (const s of ticketSkills(t)) {
    const own = skillOwner(plugins, s);
    if (own) used.set(own.plugin.name, own.plugin);
  }
  if (t.role) for (const p of pluginsOf(home, t.role)) used.set(p.name, p);
  const here = [...used.values()].filter(installsHere).map((p) => p.name);
  return here.length
    ? `${m.name} doesn't have the ${here.join(", ")} plugin${here.length === 1 ? "" : "s"} set up (they run on this machine)`
    : null;
}

/** BRIEFING: the plugins installed, and the first thing to do for each that isn't ready. */
export function briefing(c: { db: Db; home: Home; cfg: Config }): string[] {
  const checks = allChecks(c);
  if (!checks.length) return [];
  return [
    `Plugins (radar plugin check <name>): ${checks
      .map((x) => `${x.plugin} ${x.status}${x.status === "ready" ? "" : ` (${nextStep(x) ?? "radar plugin check"})`}`)
      .join(" · ")}`,
  ];
}
