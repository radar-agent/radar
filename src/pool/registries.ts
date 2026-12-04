// Package registry credentials for installs, without tokens on disk.
//
// A repo's own .npmrc says which registries it installs from (`@scope:registry=https://npm.pkg.github.com`) and, by
// convention, never carries credentials: those come from each developer's machine. On Radar's machine that's:
//   - `radar registry add <host> --token-command "gh auth token"` (or --token-env VAR): Radar runs the command when
//     it installs and when a worker starts, and passes the token as `npm_config_//<host>/:_authToken`, which npm
//     and pnpm (11 and 12) both read. Only the command is stored; the token lives in the process environment.
//   - <home>/npmrc, if you create one: used instead of ~/.npmrc for everything Radar runs (NPM_CONFIG_USERCONFIG).
//   - otherwise ~/.npmrc, as for any developer.
// `radar now` checks each repo's registries against these before anything runs, so a missing credential shows up
// as a problem to fix instead of a half-finished install.
//
// On a worker machine there are no credentials at all: its installs go through the hub, which adds its own
// (src/node/registry-proxy.ts). nodeRegistryEnv points each private scope at the node's door, with the run's token.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Db } from "../data/db.ts";
import { type Config, loadConfig, patchConfig } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { readSecret } from "../secrets/vault.ts";

export type Registry = { host: string; tokenCommand?: string[]; tokenEnv?: string; tokenSecret?: string };
type Vault = { home: Home; db: Db } | null;

/** `https://npm.pkg.github.com/` and `npm.pkg.github.com` both become `npm.pkg.github.com/`, the npmrc key form. */
export const normalHost = (urlOrHost: string) =>
  `${urlOrHost
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/^\/\//, "")
    .replace(/\/+$/, "")}/`;

const PUBLIC = new Set(["registry.npmjs.org/", "registry.yarnpkg.com/", "registry.npmjs.com/"]);

/** The non-public registries a repo's .npmrc names, with the scope each serves (null: the default registry). */
export function npmrcEntries(repoPath: string): { scope: string | null; host: string }[] {
  const p = join(repoPath, ".npmrc");
  if (!existsSync(p)) return [];
  const out: { scope: string | null; host: string }[] = [];
  for (const line of readFileSync(p, "utf8").split("\n")) {
    const m = /^\s*(?:(@[\w.-]+):)?registry\s*=\s*(\S+)/.exec(line);
    if (m?.[2] && !m[2].includes("${")) {
      const h = normalHost(m[2]);
      if (!PUBLIC.has(h)) out.push({ scope: m[1] ?? null, host: h });
    }
  }
  return out;
}

/** The non-public registries a repo installs from, per its .npmrc. */
export function registriesOf(repoPath: string): string[] {
  return [...new Set(npmrcEntries(repoPath).map((e) => e.host))];
}

/** The npmrc Radar's installs and workers read: <home>/npmrc when you've made one, else ~/.npmrc. */
export const userNpmrc = (home: Home) => (existsSync(join(home.root, "npmrc")) ? join(home.root, "npmrc") : join(homedir(), ".npmrc"));

/** Whether an npmrc has a credential line for the host (looks at keys only, never reads values out). */
function npmrcHasAuth(path: string, host: string): boolean {
  if (!existsSync(path)) return false;
  const key = `//${host}:`;
  return readFileSync(path, "utf8")
    .split("\n")
    .some((l) => l.trim().startsWith(key) && /:(_authToken|_auth|_password)\s*=/.test(l));
}

function token(r: Registry, vault: Vault): { ok: true; value: string } | { ok: false; why: string } {
  if (r.tokenSecret) {
    if (!vault) return { ok: false, why: `${r.tokenSecret} is in Radar's vault, which this caller can't open` };
    const v = readSecret(vault, r.tokenSecret);
    return v.value ? { ok: true, value: v.value } : { ok: false, why: v.why ?? `${r.tokenSecret} has no value` };
  }
  if (r.tokenEnv) {
    const v = process.env[r.tokenEnv];
    return v ? { ok: true, value: v } : { ok: false, why: `$${r.tokenEnv} isn't set` };
  }
  if (r.tokenCommand?.length) {
    const [cmd, ...args] = r.tokenCommand;
    const out = run(cmd as string, args, { timeoutMs: 15_000 });
    const v = out.stdout.trim().split("\n")[0]?.trim() ?? "";
    if (out.ok && v) return { ok: true, value: v };
    return { ok: false, why: `\`${r.tokenCommand.join(" ")}\` failed${out.stderr.trim() ? `: ${out.stderr.trim().split("\n")[0]}` : ""}` };
  }
  return { ok: false, why: "no --secret, --token-command or --token-env" };
}

/** The hub's credential for a registry host, from its registry settings. */
export function registryToken(
  home: Home,
  cfg: Pick<Config, "registries">,
  db: Db | null,
  host: string,
): { ok: true; value: string } | { ok: false; why: string } {
  const r = cfg.registries.find((x) => normalHost(x.host) === normalHost(host));
  return r ? token(r, db ? { home, db } : null) : { ok: false, why: "no radar registry entry for it" };
}

/** The environment that gives an install (or a worker, and the hooks it runs) its registry credentials. On a worker
 *  machine (a run with a door to the hub), `repoPath`'s private registries go through the hub instead. */
export function installEnv(
  home: Home,
  cfg: Pick<Config, "registries"> = loadConfig(home),
  db: Db | null = null,
  repoPath?: string,
): Record<string, string> {
  if (process.env.RADAR_NODE_URL && process.env.RADAR_RUN_TOKEN && repoPath)
    return nodeRegistryEnv(repoPath, process.env.RADAR_NODE_URL, process.env.RADAR_RUN_TOKEN);
  const env: Record<string, string> = {};
  if (existsSync(join(home.root, "npmrc"))) env.NPM_CONFIG_USERCONFIG = join(home.root, "npmrc");
  for (const r of cfg.registries) {
    const t = token(r, db ? { home, db } : null);
    if (t.ok) env[`npm_config_//${normalHost(r.host)}:_authToken`] = t.value;
  }
  return env;
}

/** Registries a repo needs that Radar can't authenticate to, and why: what `radar now` reports. */
export function credentialProblems(
  home: Home,
  cfg: Pick<Config, "registries">,
  repo: { name: string; path: string },
  db: Db | null = null,
): string[] {
  const out: string[] = [];
  for (const host of registriesOf(repo.path)) {
    const configured = cfg.registries.find((r) => normalHost(r.host) === host);
    if (configured) {
      const t = token(configured, db ? { home, db } : null);
      if (!t.ok) out.push(`repo ${repo.name} installs from ${host}, but Radar can't get its token: ${t.why}`);
      continue;
    }
    if (npmrcHasAuth(userNpmrc(home), host)) continue;
    const gh = host.startsWith("npm.pkg.github.com");
    out.push(
      `repo ${repo.name} installs packages from ${host} and Radar has no credentials for it, so installs will fail (fix: radar registry add ${host.replace(/\/$/, "")} ${gh ? '--token-command "gh auth token"' : "--secret <NAME> (after radar secret set <NAME>)"})`,
    );
  }
  return out;
}

/** Install output that means the registry refused the credentials (or got none). */
export const isAuthFailure = (text: string) =>
  /\b(E?40[13])\b|Unauthorized|Forbidden|ERR_PNPM_FETCH_40[13]|authentication required|no authorization header/i.test(text);

/** On a worker machine: the environment that sends an install's private registries through the hub. Each scope (and
 *  a default registry) the repo's .npmrc names goes to the door's /registry/<host>/, with the run's token as its
 *  credential. Public registries are left alone. */
export function nodeRegistryEnv(repoPath: string, door: string, runToken: string): Record<string, string> {
  const entries = npmrcEntries(repoPath);
  if (!entries.length) return {};
  const env: Record<string, string> = {};
  for (const e of entries) {
    const url = `${door}/registry/${e.host}`;
    if (e.scope) env[`npm_config_${e.scope}:registry`] = url;
    else env.npm_config_registry = url;
  }
  env[`npm_config_${door.replace(/^https?:/, "")}/registry/:_authToken`] = runToken;
  return env;
}

/** Adds a registry (or replaces the one for its host) in config; returns whether its token can be had right now. */
export function addRegistry(home: Home, db: Db, list: Registry[], entry: Registry): boolean {
  const h = normalHost(entry.host);
  patchConfig(home, { registries: [...list.filter((r) => normalHost(r.host) !== h), entry] });
  return Object.keys(installEnv(home, { registries: [entry] }, db)).some((k) => k.startsWith("npm_config_//"));
}

/** Removes the registry for `host` from config; false when there was none. */
export function removeRegistry(home: Home, list: Registry[], host: string): boolean {
  const others = list.filter((r) => normalHost(r.host) !== normalHost(host));
  if (others.length === list.length) return false;
  patchConfig(home, { registries: others });
  return true;
}
