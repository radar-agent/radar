// The vault: where the person's credentials live, so that Radar's own code can use them and agents never see them.
//
//   - Values go to the OS keychain when there is one (macOS: through /usr/bin/security, so the keychain's per-app
//     access list names that stable binary and a Node upgrade doesn't prompt again), else to <home>/vault.env, a
//     0600 file. A secret can instead be a reference: `op://vault/item/field` (1Password's CLI) or `cmd:<command>`
//     (any command that prints it), resolved each time it's used, so nothing is copied out of a secret manager.
//   - The database keeps only what's safe to show: each secret's name, where it lives, the last four characters,
//     when it was set and last used. Never the value.
//   - Values are written (`radar secret set` reads a hidden prompt or stdin) and read back only inside Radar's own
//     processes, at the moment they're needed. Nothing exports them into an agent's environment, and the policy
//     engine refuses an agent every command that would print one.
import { chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../data/db.ts";
import { event } from "../data/db.ts";
import * as secrets from "../data/tables/secrets.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";

export type Backend = "keychain" | "file";
export type Source = Backend | "op" | "cmd";
export type SecretMeta = {
  name: string;
  source: Source;
  ref: string | null;
  tail: string;
  set_at: number;
  set_by: string;
  last_used_at: number | null;
};

export class SecretError extends Error {
  override name = "SecretError";
}

export const NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const SECURITY = "/usr/bin/security";

/** Which store new values go to: RADAR_VAULT=file|keychain forces one (tests use file); else the keychain on macOS. */
export function backend(): Backend {
  const forced = process.env.RADAR_VAULT;
  if (forced === "file" || forced === "keychain") return forced;
  return process.platform === "darwin" && existsSync(SECURITY) ? "keychain" : "file";
}

/** One keychain service per Radar home, so profiles and test homes never share secrets. */
const service = (home: Home) => `radar:${home.root}`;
export const vaultFile = (home: Home) => join(home.root, "vault.env");

const tailOf = (v: string) => (v.length >= 12 ? v.slice(-4) : "");
const checkName = (name: string) => {
  if (!NAME_RE.test(name)) throw new SecretError(`a secret's name is UPPER_SNAKE_CASE, like SLACK_BOT_TOKEN (got ${JSON.stringify(name)})`);
};

// ------------------------------------------------------------------------------------------- the 0600 file
function readFile(home: Home): Map<string, string> {
  const p = vaultFile(home);
  const out = new Map<string, string>();
  if (!existsSync(p)) return out;
  if ((statSync(p).mode & 0o077) !== 0) chmodSync(p, 0o600); // someone loosened it: tighten before reading
  for (const line of readFileSync(p, "utf8").split("\n")) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    try {
      out.set(m[1] as string, JSON.parse(m[2] as string) as string);
    } catch {}
  }
  return out;
}

function writeFile(home: Home, values: Map<string, string>): void {
  const p = vaultFile(home);
  const tmp = `${p}.tmp`;
  const body = [
    "# Radar's secrets. Written by `radar secret set`; don't edit or share. Agents can't read this file.",
    ...[...values].map(([k, v]) => `${k}=${JSON.stringify(v)}`),
    "",
  ].join("\n");
  writeFileSync(tmp, body, { mode: 0o600 });
  renameSync(tmp, p);
  chmodSync(p, 0o600);
}

// ----------------------------------------------------------------------------------------------- keychain
// `security -i` reads its commands from stdin, so the value never appears in a process list or a shell history.
const quoteForSecurity = (s: string) => {
  if (/["\\\n\r]/.test(s))
    throw new SecretError("this value has a quote, backslash or line break, which the keychain path can't take; use RADAR_VAULT=file");
  return `"${s}"`;
};

function keychainSet(home: Home, name: string, value: string): void {
  const line = `add-generic-password -U -s ${quoteForSecurity(service(home))} -a ${quoteForSecurity(name)} -T ${SECURITY} -l ${quoteForSecurity(`Radar: ${name}`)} -w ${quoteForSecurity(value)}\n`;
  const r = run(SECURITY, ["-i"], { input: line, timeoutMs: 30_000 });
  if (!r.ok || /error|fail/i.test(r.stderr))
    throw new SecretError(`the keychain refused it: ${r.stderr.trim().split("\n")[0] ?? "no reason given"}`);
}

function keychainGet(home: Home, name: string): string | null {
  const r = run(SECURITY, ["find-generic-password", "-s", service(home), "-a", name, "-w"], { timeoutMs: 30_000 });
  return r.ok ? r.stdout.replace(/\n$/, "") : null;
}

function keychainDelete(home: Home, name: string): void {
  run(SECURITY, ["delete-generic-password", "-s", service(home), "-a", name], { timeoutMs: 30_000 });
}

// ------------------------------------------------------------------------------------------------ the API
export function listSecrets(db: Db): SecretMeta[] {
  return secrets.list(db, {}, { order: [["name", "asc"]] }) as SecretMeta[];
}

export const getMeta = (db: Db, name: string) => secrets.get(db, name) as SecretMeta | undefined;

/** Stores a value (in the keychain or the file) or a reference (`op://…`, `cmd:…`). */
export function setSecret(c: { home: Home; db: Db }, actor: string, name: string, value: string): SecretMeta {
  checkName(name);
  const v = value.replace(/\r?\n$/, "");
  if (!v) throw new SecretError(`an empty value; to remove a secret: radar secret rm ${name}`);
  const old = getMeta(c.db, name);
  let source: Source;
  let ref: string | null = null;
  if (v.startsWith("op://")) {
    source = "op";
    ref = v;
  } else if (v.startsWith("cmd:")) {
    source = "cmd";
    ref = v.slice(4).trim();
    if (!ref) throw new SecretError("cmd: needs a command that prints the secret");
  } else {
    source = backend();
    if (source === "keychain") keychainSet(c.home, name, v);
    else {
      const all = readFile(c.home);
      all.set(name, v);
      writeFile(c.home, all);
    }
  }
  // A value that moved between stores leaves nothing behind in the old one.
  if (old && old.source !== source) dropValue(c.home, old);
  const tail = ref ? "" : tailOf(v);
  secrets.upsert(c.db, name, source, ref, tail, nowMs(), actor);
  event(c.db, actor, "secret_set", null, { name, source }); // the name and where it lives; never the value
  forgetValues();
  return getMeta(c.db, name) as SecretMeta;
}

function dropValue(home: Home, m: SecretMeta): void {
  if (m.source === "keychain") keychainDelete(home, m.name);
  if (m.source === "file") {
    const all = readFile(home);
    if (all.delete(m.name)) writeFile(home, all);
  }
}

export function deleteSecret(c: { home: Home; db: Db }, actor: string, name: string): boolean {
  const m = getMeta(c.db, name);
  if (!m) return false;
  dropValue(c.home, m);
  secrets.remove(c.db, name);
  event(c.db, actor, "secret_deleted", null, { name });
  forgetValues();
  return true;
}

/** Reads a secret's value, inside Radar's own process, at the moment it's needed. Null when it isn't in the vault or
 * can't be read right now (`why` says which). */
export function readSecret(c: { home: Home; db: Db }, name: string, o: { touch?: boolean } = {}): { value: string | null; why?: string } {
  const m = getMeta(c.db, name);
  if (!m) return { value: null, why: `${name} isn't in Radar's vault (radar secret set ${name})` };
  let value: string | null = null;
  let why: string | undefined;
  if (m.source === "keychain") {
    value = keychainGet(c.home, name);
    if (value === null) why = `${name} is missing from the keychain (radar secret set ${name})`;
  } else if (m.source === "file") {
    value = readFile(c.home).get(name) ?? null;
    if (value === null) why = `${name} is missing from ${vaultFile(c.home)} (radar secret set ${name})`;
  } else {
    const r =
      m.source === "op"
        ? run("op", ["read", "--no-newline", m.ref as string], { timeoutMs: 30_000 })
        : run("sh", ["-c", m.ref as string], { timeoutMs: 30_000 });
    value = r.ok && r.stdout.trim() ? r.stdout.trim().split("\n")[0]?.trim() || null : null;
    if (value === null)
      why = `${m.source === "op" ? "op read" : `\`${m.ref}\``} gave no value for ${name}${r.stderr.trim() ? `: ${r.stderr.trim().split("\n")[0]}` : ""}`;
  }
  if (value !== null && o.touch !== false) secrets.patch(c.db, name, { last_used_at: nowMs() });
  return value === null ? { value, why } : { value };
}

/** A secret from the vault, else from Radar's own environment (how registries and the like worked before the vault). */
export function secretOrEnv(c: { home: Home; db: Db }, name: string): { value: string | null; why?: string } {
  const v = readSecret(c, name);
  if (v.value !== null) return v;
  const env = process.env[name];
  return env ? { value: env } : { value: null, why: `${name} isn't in Radar's vault or its environment (radar secret set ${name})` };
}

// The values themselves, for the redactor and the exposure check. Cached per process; reset whenever one changes.
let cached: Map<string, string> | null = null;
export function forgetValues(): void {
  cached = null;
}
export function allValues(c: { home: Home; db: Db }): Map<string, string> {
  if (cached) return cached;
  const out = new Map<string, string>();
  for (const m of listSecrets(c.db)) {
    const v = readSecret(c, m.name, { touch: false }).value;
    if (v && v.length >= 8) out.set(m.name, v);
  }
  cached = out;
  return out;
}

// ----------------------------------------------------------------------------------------- importing .env
/** Parses a dotenv file: KEY=value, quoted or not, `export ` allowed, comments and blank values skipped. */
export function parseDotenv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    let v = (m[2] as string).trim();
    if (/^["']/.test(v)) {
      const q = v[0] as string;
      const end = v.indexOf(q, 1);
      v = end > 0 ? v.slice(1, end) : v.slice(1);
      if (q === '"') v = v.replace(/\\n/g, "\n").replace(/\\"/g, '"');
    } else v = v.replace(/\s+#.*$/, "").trim();
    if (v) out.set(m[1] as string, v);
  }
  return out;
}

/** Values that are clearly an example's placeholder, not a credential. */
const placeholder = (v: string) => /replace[-_ ]?me|changeme|^x+$|^<.*>$|your[-_ ]/i.test(v);

/** Moves a .env file's credentials into the vault. Returns what it did, by name only. */
export function importDotenv(
  c: { home: Home; db: Db },
  actor: string,
  path: string,
  only?: string[],
): { imported: string[]; skipped: { name: string; why: string }[] } {
  const found = parseDotenv(readFileSync(path, "utf8"));
  const imported: string[] = [];
  const skipped: { name: string; why: string }[] = [];
  for (const [k, v] of found) {
    if (only && !only.includes(k)) continue;
    if (!NAME_RE.test(k)) skipped.push({ name: k, why: "not an UPPER_SNAKE_CASE name" });
    else if (placeholder(v)) skipped.push({ name: k, why: "a placeholder, not a value" });
    else {
      setSecret(c, actor, k, v);
      imported.push(k);
    }
  }
  return { imported, skipped };
}
