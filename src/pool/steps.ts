// Checkout setup: what a repo needs beyond its dependency install before an agent can work in a checkout, and what to
// tear down after. Isolation comes from what Radar hands each checkout (COMPOSE_PROJECT_NAME, a block of ports from
// RADAR_PORT_BASE), never from the script's own logic.
//
//   setup    on every lease, after the install: migrations, generated files, a .env from .env.example
//   up       start the checkout's services
//   health   run until it passes (or its timeout): the gate before the agent starts
//   down     on release: stop the services and drop their volumes
//   env      variables the agent gets once the services are up: `NAME: template`, where `${VAR}` is one of the
//            checkout's variables (RADAR_PORT_BASE, COMPOSE_PROJECT_NAME, …) and `{port:<service>:<port>}` is the host
//            port compose published for a service's port (`docker compose port`). Never secrets: they're shown in full.
//
// Each is an argv with a timeout, in the repo's settings, with a per-machine override. A step runs in its own process
// group with the checkout's environment and no secrets; on its timeout it gets SIGTERM, then SIGKILL five seconds
// later. A failed setup, up or health is the machine's fault, not the agent's: the run stops before the agent starts,
// costs no attempt, and rules that machine out for that repo for a while (src/machines/health.ts). A failed down is
// logged and left to the sweep; it never blocks a release.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { agentEnv } from "../lib/agent-env.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";

export const STEP_NAMES = ["setup", "up", "health", "down"] as const;
export type StepName = (typeof STEP_NAMES)[number];
/** One step: the command (an argv) and how long it may take, in seconds. */
export type Step = { run: string[]; timeout?: number };
export type Steps = Partial<Record<StepName, Step>> & { env?: Record<string, string> };

/** How long each step gets unless it says. */
export const STEP_TIMEOUT: Record<StepName, number> = { setup: 600, up: 300, health: 120, down: 120 };

/** The steps for a repo whose services are its compose file (`radar repo services <repo> compose`). Compose waits for
 *  each service's own healthcheck, so `up` is the gate; `down` drops the checkout's volumes too. */
export const COMPOSE_STEPS: Steps = {
  up: { run: ["docker", "compose", "up", "--detach", "--wait", "--wait-timeout", "240"], timeout: 300 },
  down: { run: ["docker", "compose", "down", "--volumes", "--remove-orphans"], timeout: 120 },
};

export class StepError extends Error {
  override name = "StepError";
}

/** A step's failure, with what it printed: it stops the run before the agent starts. */
export class SetupFailed extends Error {
  override name = "SetupFailed";
  step: StepName;
  output: string;
  constructor(step: StepName, why: string, output: string) {
    super(`the checkout's ${step} step ${why}`);
    this.step = step;
    this.output = output;
  }
}

export function validateSteps(s: unknown): Steps {
  if (s === null || typeof s !== "object" || Array.isArray(s))
    throw new StepError('steps is an object: {"setup": {"run": ["./scripts/setup.sh"]}, "up": …}');
  for (const [k, v] of Object.entries(s as Record<string, unknown>)) {
    if (k === "env") {
      validateEnv(v);
      continue;
    }
    if (!STEP_NAMES.includes(k as StepName)) throw new StepError(`${k} isn't a step (${STEP_NAMES.join(", ")})`);
    const step = v as Step;
    if (!step || !Array.isArray(step.run) || !step.run.length || !step.run.every((a) => typeof a === "string" && a.length))
      throw new StepError(`${k}.run is a command, as an argv: ["docker", "compose", "up", "--wait"]`);
    if (step.timeout !== undefined && (!Number.isInteger(step.timeout) || step.timeout < 1 || step.timeout > 3600))
      throw new StepError(`${k}.timeout is 1..3600 seconds`);
  }
  return s as Steps;
}

/** Names Radar sets itself, or that change what every program in the agent's shell runs, which a repo can't set. */
const RESERVED_ENV =
  /^(RADAR_.*|COMPOSE_PROJECT_NAME|PATH|HOME|SHELL|USER|NODE_OPTIONS|LD_.*|DYLD_.*|BASH_ENV|ENV|PYTHONPATH|PYTHONSTARTUP|PERL5OPT|RUBYOPT|GIT_.*|SSH_.*)$/;

export function validateEnv(v: unknown): Record<string, string> {
  if (v === null || typeof v !== "object" || Array.isArray(v))
    // biome-ignore lint/suspicious/noTemplateCurlyInString: ${VAR} is the env template syntax, shown as typed
    throw new StepError('env is an object of templates: {"DATABASE_URL": "postgresql://localhost:${RADAR_PORT_BASE}/app"}');
  for (const [k, t] of Object.entries(v as Record<string, unknown>)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) throw new StepError(`env ${k}: a name is upper case, digits and _`);
    if (RESERVED_ENV.test(k)) throw new StepError(`env ${k} is Radar's own or changes what every program runs: not a repo's to set`);
    if (typeof t !== "string") throw new StepError(`env ${k} is a string template`);
    for (const m of t.matchAll(/\{port:([^}]*)\}/g))
      if (!/^[A-Za-z0-9_.-]+:\d+(\/(tcp|udp))?$/.test(m[1] ?? ""))
        throw new StepError(`env ${k}: {port:<service>:<port>}, e.g. {port:postgres:5432}`);
  }
  return v as Record<string, string>;
}

/** The agent's variables from the repo's `env` templates, resolved in the checkout once its services are up. A
 *  variable whose port compose can't name is left out and logged: the agent's tests then say what's missing. */
export function resolveEnv(
  env: Record<string, string> | undefined,
  cwd: string,
  vars: Record<string, string>,
  log: Logger,
): Record<string, string> {
  const out: Record<string, string> = {};
  const ports = new Map<string, string | null>();
  const port = (spec: string): string | null => {
    if (!ports.has(spec)) {
      const [service, p] = spec.split(":") as [string, string];
      const r = spawnSync("docker", ["compose", "port", service, p], { cwd, env: vars, encoding: "utf8", timeout: 20_000 });
      const host = r.status === 0 ? (/:(\d+)\s*$/.exec((r.stdout ?? "").trim().split("\n")[0] ?? "")?.[1] ?? null) : null;
      ports.set(spec, host);
    }
    return ports.get(spec) ?? null;
  };
  for (const [name, template] of Object.entries(env ?? {})) {
    let missing: string | null = null;
    const fill = (got: string | null | undefined, placeholder: string): string => {
      if (got != null) return got;
      missing ??= placeholder;
      return "";
    };
    const value = template
      .replace(/\$\{([A-Z_][A-Z0-9_]*)\}/g, (whole, v: string) => fill(vars[v], whole))
      .replace(/\{port:([^}]*)\}/g, (whole, spec: string) => fill(port(spec), whole));
    if (missing) log.warn("steps.env_missing", `${name} not set: ${missing} has no value in this checkout`);
    else out[name] = value;
  }
  return out;
}

/** A command as typed: a JSON argv as it is (`["make", "up"]`), anything else through the shell (`make up && make seed`). */
export function parseCommand(v: string): string[] {
  const t = v.trim();
  if (t.startsWith("[")) {
    const argv = JSON.parse(t) as unknown;
    if (!Array.isArray(argv) || !argv.length || !argv.every((a) => typeof a === "string"))
      throw new StepError("a command in [ ] is a JSON list of strings");
    return argv as string[];
  }
  if (!t) throw new StepError("an empty command");
  return ["sh", "-c", t];
}

/** The repo's steps with a machine's overrides on top (a machine's own `up`, say, where its Docker differs). */
export function mergeSteps(repo: Steps, machine: Steps | undefined): Steps {
  return { ...repo, ...(machine ?? {}) };
}

/** What a step runs with: the allowlisted environment agents get (no tokens from your shell), the checkout's own
 *  variables (its compose project, its ports), its installed tools first on PATH, and Docker's own settings. */
export function stepEnv(cwd: string, slotVars: Record<string, string>, pass: string[] = []): Record<string, string> {
  const docker = Object.keys(process.env).filter((k) => /^(DOCKER_[A-Z_]+|COMPOSE_[A-Z_]+)$/.test(k) && k !== "COMPOSE_PROJECT_NAME");
  const env = agentEnv("custom", slotVars, { pass: [...pass, ...docker] });
  const bin = join(cwd, "node_modules", ".bin");
  if (existsSync(bin)) env.PATH = `${bin}${delimiter}${env.PATH ?? ""}`;
  return env;
}

export type StepResult = { ok: boolean; code: number | null; timedOut: boolean; output: string; ms: number };

/** Runs one step to the end or its timeout, in its own process group. `output` keeps the last 64 KB. */
export function runStep(
  step: Step,
  name: StepName,
  cwd: string,
  env: Record<string, string>,
  onLine?: (l: string) => void,
): Promise<StepResult> {
  const t0 = nowMs();
  const timeoutMs = (step.timeout ?? STEP_TIMEOUT[name]) * 1000;
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    const add = (d: Buffer) => {
      const s = d.toString("utf8");
      output = `${output}${s}`.slice(-65_536);
      if (onLine) for (const l of s.split("\n")) if (l.trim()) onLine(l);
    };
    const [cmd, ...args] = step.run;
    const child = spawn(cmd as string, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const group = (sig: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {}
    };
    let killer: NodeJS.Timeout | null = null;
    const timer = setTimeout(() => {
      timedOut = true;
      group("SIGTERM");
      killer = setTimeout(() => group("SIGKILL"), 5000);
    }, timeoutMs);
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, code: 127, timedOut: false, output: `couldn't run ${cmd}: ${e.message}`, ms: nowMs() - t0 });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killer) clearTimeout(killer);
      group("SIGKILL"); // anything it left running in its group
      resolve({ ok: code === 0 && !timedOut, code, timedOut, output: output.trim(), ms: nowMs() - t0 });
    });
  });
}

const tail = (s: string, n = 40) =>
  s
    .split("\n")
    .filter((l) => l.trim())
    .slice(-n)
    .join("\n");

/** Readies a leased checkout: setup, then up, then health until it passes. Throws SetupFailed with the step's output. */
export async function prepareCheckout(
  steps: Steps,
  cwd: string,
  env: Record<string, string>,
  log: Logger,
  show: (l: string) => void = () => {},
): Promise<void> {
  for (const name of ["setup", "up"] as const) {
    const step = steps[name];
    if (!step) continue;
    show(`\x1b[2m${name}: ${step.run.join(" ")}\x1b[0m`);
    log.info(`steps.${name}`, step.run.join(" "));
    const r = await runStep(step, name, cwd, env, (l) => show(`\x1b[2m  ${l}\x1b[0m`));
    if (!r.ok)
      throw new SetupFailed(name, r.timedOut ? `timed out after ${Math.round(r.ms / 1000)}s` : `failed (exit ${r.code})`, tail(r.output));
    log.info(`steps.${name}_done`, `${name} done`, { ms: r.ms });
  }
  const health = steps.health;
  if (!health) return;
  const until = nowMs() + (health.timeout ?? STEP_TIMEOUT.health) * 1000;
  let last: StepResult | null = null;
  show(`\x1b[2mhealth: ${health.run.join(" ")} (until it passes)\x1b[0m`);
  while (nowMs() < until) {
    last = await runStep({ run: health.run, timeout: Math.max(1, Math.ceil((until - nowMs()) / 1000)) }, "health", cwd, env);
    if (last.ok) {
      log.info("steps.healthy", "the health check passed");
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new SetupFailed("health", `didn't pass within ${health.timeout ?? STEP_TIMEOUT.health}s`, tail(last?.output ?? ""));
}

/** Tears a checkout's services down on release. Synchronous (a release is), bounded by the step's timeout; a failure is
 *  logged and left to the sweep. */
export function teardown(steps: Steps, cwd: string, env: Record<string, string>, log: Logger): boolean {
  const down = steps.down;
  if (!down || !existsSync(cwd)) return true;
  const [cmd, ...args] = down.run;
  const r = spawnSync(cmd as string, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: (down.timeout ?? STEP_TIMEOUT.down) * 1000,
    killSignal: "SIGKILL",
  });
  if (r.status === 0) {
    log.info("steps.down", "services down");
    return true;
  }
  log.warn(
    "steps.down_failed",
    `down failed (${r.error?.message ?? `exit ${r.status}`}); the start-up sweep tries again: ${tail(`${r.stdout ?? ""}\n${r.stderr ?? ""}`, 5)}`,
  );
  return false;
}

type ComposeProject = { Name: string; ConfigFiles?: string };

/** Docker's compose projects, running or stopped; none where Docker isn't installed or isn't running. */
function composeProjects(): ComposeProject[] {
  const ls = spawnSync("docker", ["compose", "ls", "--all", "--format", "json"], { encoding: "utf8", timeout: 20_000 });
  if (ls.status !== 0) return [];
  try {
    return JSON.parse(ls.stdout || "[]") as ComposeProject[];
  } catch {
    return [];
  }
}

/** Whether a project was started from files in one of `dirs` (a checkout), whatever it's called. */
const startedIn = (p: ComposeProject, dirs: string[]) =>
  (p.ConfigFiles ?? "").split(",").some((f) => dirs.some((d) => f.trim().startsWith(`${d.replace(/\/+$/, "")}/`)));

function composeDown(names: string[], log: Logger, why: string): string[] {
  const stopped: string[] = [];
  for (const name of names) {
    const r = spawnSync("docker", ["compose", "-p", name, "down", "--volumes", "--remove-orphans"], { encoding: "utf8", timeout: 120_000 });
    if (r.status === 0) stopped.push(name);
    else log.warn("steps.sweep_failed", `couldn't stop ${name}: ${(r.stderr ?? "").trim().split("\n").at(-1) ?? r.status}`);
  }
  if (stopped.length) log.info("steps.swept", `stopped ${stopped.length} compose project(s) ${why}: ${stopped.join(", ")}`);
  return stopped;
}

/** On a checkout's release: stops every compose project started from its files, whatever its name (a repo's scripts
 *  may not use COMPOSE_PROJECT_NAME). Never blocks the release. */
export function stopStacksIn(dir: string, log: Logger): string[] {
  return composeDown(
    composeProjects()
      .filter((p) => startedIn(p, [dir]))
      .map((p) => p.Name),
    log,
    "the released checkout started",
  );
}

/** At start-up: stops compose projects named like a checkout's (radar-*) that no leased checkout holds, and any started
 *  from a checkout that's free now, so services a crashed run left don't pile up. Does nothing where Docker isn't
 *  installed. Returns the projects it stopped. */
export function sweepCompose(held: Set<string>, log: Logger, freeCheckouts: string[] = []): string[] {
  const stale = composeProjects().filter((p) => (/^radar-.+-s\d+$/.test(p.Name) && !held.has(p.Name)) || startedIn(p, freeCheckouts));
  return composeDown(
    stale.map((p) => p.Name),
    log,
    "no checkout holds",
  );
}
