// Running subprocesses: argv arrays only (never a shell string), output captured, a timeout always set.

import { spawnSync } from "node:child_process";
import { nowMs } from "./time.ts";

export type RunResult = { ok: boolean; status: number | null; stdout: string; stderr: string; ms: number };

export class RunError extends Error {
  override name = "RunError";
}

/** Settings every git Radar runs gets, unless its caller set the same one: no hooks, and no fsmonitor command. Checkouts
 *  share the person's clone's .git, where an agent could plant a hook (a reference-transaction hook fires on any
 *  fetch, switch or commit), and Radar's git runs with Radar's environment, outside the agent's guardrails. A git `-c`
 *  wins over these, so the one place a repo's hook should run (the pre-push in forgePush, src/prs/prs.ts) runs it
 *  outside git, or for a push it can't describe, passes `-c core.hooksPath=…`. Given as GIT_CONFIG_* variables, after
 *  any the caller set. */
const SAFE_GIT: [string, string][] = [
  ["core.hooksPath", "/dev/null"],
  ["core.fsmonitor", "false"],
];
export function safeGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const n = Number(env.GIT_CONFIG_COUNT ?? 0) || 0;
  const set = new Set(Array.from({ length: n }, (_, i) => env[`GIT_CONFIG_KEY_${i}`]?.toLowerCase()));
  const add = SAFE_GIT.filter(([k]) => !set.has(k.toLowerCase()));
  const out: NodeJS.ProcessEnv = { ...env, GIT_CONFIG_COUNT: String(n + add.length) };
  add.forEach(([k, v], i) => {
    out[`GIT_CONFIG_KEY_${n + i}`] = k;
    out[`GIT_CONFIG_VALUE_${n + i}`] = v;
  });
  return out;
}

export function run(
  cmd: string,
  args: string[],
  o: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: string } = {},
): RunResult {
  const t0 = nowMs();
  const r = spawnSync(cmd, args, {
    cwd: o.cwd,
    env: cmd === "git" ? safeGitEnv(o.env ?? process.env) : (o.env ?? process.env),
    encoding: "utf8",
    timeout: o.timeoutMs ?? 60_000,
    input: o.input,
    maxBuffer: 64 * 2 ** 20,
  });
  const stderr = r.error ? `${r.error.message}\n${r.stderr ?? ""}` : (r.stderr ?? "");
  return { ok: r.status === 0, status: r.status, stdout: r.stdout ?? "", stderr, ms: nowMs() - t0 };
}

/** `run`, throwing a RunError naming the command and its stderr when it fails; returns trimmed stdout. */
export function must(cmd: string, args: string[], o: Parameters<typeof run>[2] = {}): string {
  const r = run(cmd, args, o);
  if (!r.ok) throw new RunError(`${cmd} ${args.join(" ")} (in ${o.cwd ?? "."}): ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}
