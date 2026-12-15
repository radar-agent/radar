// The plugins that roles use and that can't run here, each with what to do (src/plugins/advice.ts): for the lead's
// "Needs fixing" and for `radar doctor`, with the disk plugins take. Checks run programs to read their versions, so a
// result is kept for a minute.
import { readdirSync } from "node:fs";
import type { Db } from "../data/db.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";
import { listRoles } from "../roles/roles.ts";
import { nextStep } from "./advice.ts";
import { checkCtx } from "./context.ts";
import { draftsDir } from "./drafts.ts";
import { pluginsOf } from "./mcp.ts";
import { dataRoot, listPlugins, pluginsDir } from "./plugins.ts";
import { checkPlugin, type PluginCheck } from "./requirements.ts";

type C = { db: Db; home: Home; cfg: Config };

let memo: { at: number; root: string; checks: PluginCheck[] } | null = null;

/** Every installed plugin's check, at most a minute old. */
export function allChecks(c: C): PluginCheck[] {
  if (memo && memo.root === c.home.root && nowMs() - memo.at < 60_000) return memo.checks;
  const ctx = checkCtx(c);
  const checks = listPlugins(c.home).map((p) => checkPlugin(ctx, p));
  memo = { at: nowMs(), root: c.home.root, checks };
  return checks;
}

/** Which roles use each plugin: a role of yours or Radar's that names it (a plugin's own roles don't count, or every
 *  plugin with a role would be in use). `jobs`: a plugin with recurring jobs counts as used, by them. */
export function usedBy(home: Home, o: { jobs?: boolean } = {}): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const r of listRoles(home))
    for (const p of pluginsOf(home, r)) if (!r.startsWith(`${p.name}:`)) by.set(p.name, [...(by.get(p.name) ?? []), r]);
  if (o.jobs)
    for (const p of listPlugins(home))
      if (p.manifest.radar.jobs?.length)
        by.set(p.name, [...(by.get(p.name) ?? []), `its jobs (${p.manifest.radar.jobs.map((j) => j.name).join(", ")})`]);
  return by;
}

/** A line per plugin a role uses that isn't ready: what it is, who uses it, the first thing to do. */
export function setupProblems(c: C): string[] {
  const by = usedBy(c.home, { jobs: true });
  return allChecks(c)
    .filter((x) => x.status !== "ready" && by.has(x.plugin))
    .map(
      (x) =>
        `The ${x.plugin} plugin (used by ${(by.get(x.plugin) ?? []).join(", ")}) is ${x.status} here (fix: ${nextStep(x) ?? `radar plugin check ${x.plugin}`}; radar plugin check ${x.plugin} has the rest)`,
    );
}

const kib = (dir: string) => {
  const r = run("du", ["-sk", dir], { timeoutMs: 60_000 });
  return r.ok ? Number(r.stdout.split(/\s/)[0]) || 0 : 0;
};
const size = (k: number) => (k > 1024 * 1024 ? `${(k / 1024 / 1024).toFixed(1)} GiB` : `${Math.round(k / 1024)} MiB`);

/** `radar doctor`'s lines: the disk plugins take, and each plugin a role uses that isn't ready. */
export function doctorChecks(c: C): { bad: boolean; what: string; fix?: string }[] {
  const plugins = listPlugins(c.home);
  if (!plugins.length) return [];
  const used = (dir: string) => {
    try {
      return readdirSync(dir).length ? kib(dir) : 0;
    } catch {
      return 0;
    }
  };
  const builtIn = plugins.filter((p) => p.origin === "built-in").length;
  const drafts = used(draftsDir(c.home));
  const out: { bad: boolean; what: string; fix?: string }[] = [
    {
      bad: false,
      what: `plugins: ${plugins.length - builtIn} of yours (${size(used(pluginsDir(c.home)))} in ${pluginsDir(c.home)}) and ${builtIn} built in; ${size(used(dataRoot(c.home)))} of their data in ${dataRoot(c.home)}${drafts ? `; ${size(drafts)} of Radar's drafts in ${draftsDir(c.home)}` : ""}`,
    },
  ];
  const by = usedBy(c.home, { jobs: true });
  for (const x of allChecks(c).filter((y) => y.status !== "ready")) {
    const used = by.get(x.plugin);
    out.push({
      bad: Boolean(used),
      what: `the ${x.plugin} plugin is ${x.status} here${used ? ` (used by ${used.join(", ")})` : " (no role uses it)"}`,
      fix: `${nextStep(x) ?? ""}${nextStep(x) ? "; " : ""}radar plugin check ${x.plugin} says why`,
    });
  }
  return out;
}
