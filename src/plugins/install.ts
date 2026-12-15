// `radar plugin install`: runs the steps a check lists, in order. Packages and setup steps write only into the plugin's
// data folder (~/.radar/plugins-data/<name>/), and the person or Radar may run them. A program for the whole machine
// (brew, apt) is the person's alone, with --programs, after `radar plugin check` has shown the exact command. A step
// that fails stops the rest and says what it printed.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import { isPerson } from "../lib/actor.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { checkCtx } from "./context.ts";
import { dataDir, findPlugin } from "./plugins.ts";
import { checkPlugin, type PluginCheck, type Step, writeStamp } from "./requirements.ts";
import { pluginEnv } from "./run.ts";

export class InstallError extends Error {
  override name = "InstallError";
}

/** The person, or Radar (the lead) acting for them: who may install into a plugin's data folder. */
export const mayInstall = (actor: Actor) => {
  const a = String(actor);
  return isPerson(a) || a === "agent:lead" || a.endsWith(" via lead");
};

export type StepResult = { step: Step; ok: boolean; output: string; ms: number };
export type InstallResult = { ran: StepResult[]; skipped: Step[]; before: PluginCheck; after: PluginCheck };

/** The last lines of what a step printed, for its failure. */
const tail = (s: string, n = 15) => s.trim().split("\n").slice(-n).join("\n");

/** Runs one step: copies its files in, runs it in the plugin's environment, leaves its stamp, checks what it made. */
function runStep(step: Step, env: NodeJS.ProcessEnv): StepResult {
  mkdirSync(step.cwd, { recursive: true });
  for (const f of step.copy ?? []) copyFileSync(f, join(step.cwd, basename(f)));
  const r = run(step.argv[0] as string, step.argv.slice(1), {
    cwd: step.cwd,
    env: { ...env, ...step.env },
    timeoutMs: 30 * 60_000,
  });
  const output = `${r.stdout}\n${r.stderr}`;
  if (!r.ok) return { step, ok: false, output: tail(output) || `exited ${r.status ?? "on a signal"}`, ms: r.ms };
  if (step.done && !existsSync(join(step.cwd, step.done)))
    return { step, ok: false, output: `it finished, but ${join(step.cwd, step.done)} isn't there, which says it's done`, ms: r.ms };
  if (step.stamp) writeStamp(step.cwd, step.stamp.kind, step.stamp.value);
  return { step, ok: true, output: tail(output, 3), ms: r.ms };
}

/** Installs what `name` is missing here. `programs`: also the programs for the whole machine (the person's only). `env`:
 *  what programs are looked up and run in (PATH), process.env by default. */
export function installPlugin(
  c: { db: Db; home: Home; cfg: Config },
  actor: Actor,
  name: string,
  o: { programs?: boolean; env?: NodeJS.ProcessEnv } = {},
): InstallResult {
  if (!mayInstall(actor))
    throw new InstallError("installing a plugin is the person's or Radar's (the lead): hand back, and say which plugin needs what");
  if (o.programs && !isPerson(String(actor)))
    throw new InstallError(
      "installing a program for the whole machine is the person's: tell them the command (radar plugin check <name> shows it) and why",
    );
  const p = findPlugin(c.home, name);
  if (!p) throw new InstallError(`no plugin ${name} (radar plugin list)`);
  const env = o.env ?? process.env;
  const ctx = checkCtx(c, { env });
  const before = checkPlugin(ctx, p);
  const ran: StepResult[] = [];
  const skipped: Step[] = [];
  mkdirSync(dataDir(c.home, p.name), { recursive: true });
  for (const step of before.steps) {
    if (step.system && !o.programs) {
      skipped.push(step);
      continue;
    }
    const r = runStep(step, pluginEnv(c, p, env, { settings: false }));
    ran.push(r);
    if (!r.ok) break;
  }
  const after = checkPlugin(checkCtx(c, { env }), findPlugin(c.home, name) ?? p);
  event(c.db, actor, "plugin_installed", null, {
    plugin: p.name,
    ran: ran.map((r) => ({ step: r.step.title, ok: r.ok, ms: r.ms })),
    skipped: skipped.map((s) => s.title),
    status: after.status,
  });
  return { ran, skipped, before, after };
}
