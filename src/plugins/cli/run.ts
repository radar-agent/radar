// `radar plugin run <name> <command> [args…]`: one of a plugin's commands, in its environment (src/plugins/run.ts).
// It checks the plugin first and stops with what's missing and the command that fixes it, rather than letting a script
// fail half way on a program that isn't there. The words after the command are the script's, flags included, as typed.
// `radar plugin mcp-serve <name> <server>` (hidden) starts one of its MCP servers for a harness.
import { spawn } from "node:child_process";
import { need, UsageError } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import type { Ctx } from "../../cli/context.ts";
import { ticketSkills } from "../../context/compile.ts";
import { getTicket } from "../../tasks/tickets.ts";
import { actionLines } from "../advice.ts";
import { settingValues } from "../config.ts";
import { checkCtx } from "../context.ts";
import * as runsTable from "../data/plugin-runs.ts";
import { pluginsOf } from "../mcp.ts";
import { findPlugin, type Plugin } from "../plugins.ts";
import { checkPlugin, expand, type Finding } from "../requirements.ts";
import { pluginEnv, pluginVars, resolveCommand } from "../run.ts";
import { finishRun } from "../runs.ts";

/** The words after `run`, as typed: Radar's parser would take the script's own flags as Radar's. */
function rawWords(): string[] {
  const argv = process.argv.slice(2);
  const i = argv.findIndex((w, k) => w === "run" && ["plugin", "plugins"].includes(argv[k - 1] ?? ""));
  return i < 0 ? [] : argv.slice(i + 1);
}

/** Stops when the calling role doesn't use the plugin: a worker gets only its role's plugins. */
function mayUse(c: Ctx, p: Plugin): void {
  const role = process.env.RADAR_ROLE;
  if (!role || role === "lead" || !c.actor.startsWith("agent:")) return;
  // A task that names one of the plugin's skills (a plugin's job files such a task) uses the plugin, whatever its role.
  const ticket = process.env.RADAR_TICKET ? getTicket(c.db, process.env.RADAR_TICKET) : null;
  if (ticketSkills(ticket).some((s) => s.startsWith(`${p.name}:`))) return;
  if (!pluginsOf(c.home, role).some((x) => x.name === p.name))
    throw new UsageError(
      `the ${role} role doesn't use the ${p.name} plugin: say in your handoff that the work needs it (radar role set ${role} --plugins …)`,
    );
}

/** What stands between the plugin and running here: its own needs, not the harness's. */
function blockers(c: Ctx, p: Plugin): { lines: string[] } | null {
  const pc = checkPlugin(checkCtx(c), p);
  const skip = (f: Finding) => f.kind === "harness" || f.kind === "mcp";
  const all = [...pc.findings, ...pc.skills.flatMap((s) => s.findings)].filter((f) => !skip(f) && f.status !== "ready");
  const broken = p.problems.filter((x) => x.level === "error");
  if (!all.length && !broken.length) return null;
  const seen = new Set<string>();
  const missing = all.filter((f) => !seen.has(f.what) && seen.add(f.what));
  return {
    lines: [
      `${p.name} can't run here yet:`,
      ...broken.map((x) => `  ✗ ${x.where}: ${x.says}`),
      ...missing.map((f) => `  ${f.status === "installable" ? "+" : "✗"} ${f.what}`),
      "To fix it:",
      ...actionLines({
        ...pc,
        findings: pc.findings.filter((f) => !skip(f)),
        skills: pc.skills.map((s) => ({ ...s, findings: s.findings.filter((f) => !skip(f)) })),
      }).map((l) => `  ${l}`),
      ...(c.actor.startsWith("agent:") && !c.actor.startsWith("agent:lead")
        ? ["You can't install it yourself: hand back with what's missing and the command above, and your lead (today, Radar) will."]
        : []),
      `(radar plugin check ${p.name} shows everything it needs; radar plugin run --anyway ${p.name} … runs it regardless)`,
    ],
  };
}

/** Runs argv as a child that shares this terminal, passing on the signals that stop it. */
function spawnInherit(argv: string[], env: NodeJS.ProcessEnv, label: string): Promise<number> {
  const child = spawn(argv[0] as string, argv.slice(1), { stdio: "inherit", env });
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => child.kill(sig));
  return new Promise<number>((done) => {
    child.on("error", (e) => {
      process.stderr.write(`${label}: ${e.message}\n`);
      done(127);
    });
    child.on("exit", (code, signal) => done(code ?? (signal ? 1 : 0)));
  });
}

export const runCommand = defineCommand({
  name: "plugin run",
  help: "radar plugin run <name> <command> [args…]   one of its commands, with its packages, folders and settings (a bin/ command, a script by path, or its main command's subcommand); it says what's missing first",
  context: { proc: "plugin-run", console: "warn" },
  run: async (c, a) => {
    for (const k of a.flags.keys()) a.flags.get(k); // the script's flags, not Radar's
    let words = rawWords();
    const anyway = words[0] === "--anyway";
    if (anyway) words = words.slice(1);
    const name = need(words[0], "a plugin (radar plugin list)");
    const command = need(words[1], `one of ${name}'s commands (radar plugin check ${name} lists them)`);
    const p = findPlugin(c.home, name);
    if (!p) throw new UsageError(`no plugin ${name} (radar plugin list)`);
    if (!p.enabled) throw new UsageError(`${name} is switched off (radar plugin on ${name})`);
    mayUse(c, p);
    if (!anyway) {
      const b = blockers(c, p);
      if (b) {
        process.stderr.write(`${b.lines.join("\n")}\n`);
        return 1;
      }
    }
    const env = pluginEnv(c, p);
    const argv = resolveCommand(c.home, p, command, env);
    if (!argv)
      throw new UsageError(
        `${name} has no command ${command}${p.bin.length ? ` (its commands: ${p.bin.join(", ")})` : ""}; a script runs by its path in the plugin (radar plugin run ${name} skills/<skill>/scripts/<file>)`,
      );
    return await spawnInherit([...argv, ...words.slice(2)], env, `${name} ${command}`);
  },
});

/** `radar plugin run-job <id>`: one background run (src/plugins/runs.ts), started detached with its log as its output. */
export const runJobCommand = defineCommand({
  name: "plugin run-job",
  hidden: true,
  context: { proc: "plugin-job", console: "off" },
  run: async (c, a) => {
    const r = runsTable.get(c.db, a.pos[0] ?? "");
    if (!r) throw new UsageError("radar plugin run-job <run id>: a run Radar started");
    const words = JSON.parse(r.command) as string[];
    const done = (exit: number, why?: string) => {
      if (why) process.stdout.write(`${why}\n`);
      finishRun(c.db, r.id, exit);
      return exit;
    };
    const p = findPlugin(c.home, r.plugin);
    if (!p?.enabled) return done(1, `${r.plugin} isn't there, or is switched off`);
    const b = blockers(c, p);
    if (b) return done(1, b.lines.join("\n"));
    const env = pluginEnv(c, p);
    const argv = resolveCommand(c.home, p, words[0] as string, env);
    if (!argv) return done(127, `${r.plugin} has no command ${words[0]}`);
    process.stdout.write(`$ radar plugin run ${r.plugin} ${words.join(" ")}   (${Temporal.Now.instant().toString().slice(0, 19)}Z)\n`);
    return done(await spawnInherit([...argv, ...words.slice(1)], env, `${r.plugin} ${words[0]}`));
  },
});

export const mcpServeCommand = defineCommand({
  name: "plugin mcp-serve",
  hidden: true,
  context: { proc: "plugin-mcp", console: "off" },
  run: async (c, a) => {
    const p = findPlugin(c.home, a.pos[0] ?? "");
    const s = p?.servers.find((x) => x.local === a.pos[1]);
    if (!p || !s || typeof s.def.command !== "string")
      throw new UsageError("radar plugin mcp-serve <plugin> <server>: one of a plugin's local MCP servers");
    const env = pluginEnv(c, p);
    const vars = pluginVars(c.home, p, settingValues(c, p.name), env);
    const args = Array.isArray(s.def.args) ? (s.def.args as unknown[]).map((x) => expand(String(x), vars)) : [];
    const own = Object.fromEntries(
      Object.entries((s.def.env ?? {}) as Record<string, unknown>)
        .map(([k, v]) => [k, expand(String(v), vars)] as const)
        .filter(([, v]) => v !== ""),
    );
    const cwd = typeof s.def.cwd === "string" ? expand(s.def.cwd, vars) : undefined;
    if (cwd) process.chdir(cwd);
    return await spawnInherit([expand(s.def.command, vars), ...args], { ...env, ...own }, s.name);
  },
});
