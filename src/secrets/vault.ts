// The vault: the person's credentials, usable by Radar's own code and never seen by agents.
//   - Values go to Radar's own keychain when there is one (macOS: <home>/radar.keychain-db, its password in the login
//     keychain; through /usr/bin/security, a stable binary for the per-app access list), else to <home>/vault.env, a
//     0600 file. A secret can instead be a reference,
//     `op://vault/item/field` or `cmd:<command>`, resolved each time it's used.
//   - The database keeps only metadata: name, where it lives, the last four characters, when set and last used.
//   - Values are read only inside Radar's own processes, when needed. Nothing exports them into an agent's
//     environment, and the policy engine refuses an agent every command that would print one.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, uptime } from "node:os";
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

// `security -i` reads its commands from stdin, so the value never appears in a process list or a shell history.
const quoteForSecurity = (s: string) => {
  if (/["\\\n\r]/.test(s))
    throw new SecretError("this value has a quote, backslash or line break, which the keychain path can't take; use RADAR_VAULT=file");
  return `"${s}"`;
};

/** Radar's own keychain, a file in its home that never locks on a timer or on sleep. The login keychain locks whenever
 *  the person's does, and a background read of a locked keychain raises a password dialog nobody may be there to
 *  answer. Its password is random and kept in the login keychain, so a copy of the home (a backup) can't open it.
 *  RADAR_KEYCHAIN names another keychain for the secrets, RADAR_LOGIN_KEYCHAIN another for its password (tests). */
export const keychainPath = (home: Home) => process.env.RADAR_KEYCHAIN || join(home.root, "radar.keychain-db");
const loginKeychain = () => process.env.RADAR_LOGIN_KEYCHAIN || join(homedir(), "Library", "Keychains", "login.keychain-db");
const passService = (home: Home) => `radar-keychain:${home.root}`;
/** When Radar last unlocked its keychain, as the boot it was in (seconds since the epoch). It stays unlocked until a
 *  reboot or logout, so the login keychain is read for its password once per boot, never on every read. */
export const keychainSessionFile = (home: Home) => join(home.root, "keychain.session");
const bootedAt = () => nowMs() / 1000 - uptime();
const sameBoot = (home: Home) => {
  try {
    return Math.abs(Number(readFileSync(keychainSessionFile(home), "utf8")) - bootedAt()) < 60;
  } catch {
    return false;
  }
};

/** Makes Radar's keychain when there's none, and unlocks it once per boot. Returns its path. */
function openKeychain(home: Home): string {
  const path = keychainPath(home);
  const q = quoteForSecurity;
  if (!existsSync(path)) {
    const pw = randomBytes(24).toString("hex");
    const kept = run(SECURITY, ["-i"], {
      input: `add-generic-password -U -s ${q(passService(home))} -a "radar" -T ${SECURITY} -l "Radar's keychain" -w ${q(pw)} ${q(loginKeychain())}\n`,
      timeoutMs: 120_000,
    });
    if (!kept.ok || /error|fail/i.test(kept.stderr))
      throw new SecretError(`couldn't keep Radar's keychain password in your login keychain: ${securitySaid(kept.stderr, pw)}`);
    const r = run(SECURITY, ["-i"], { input: `create-keychain -p ${q(pw)} ${q(path)}\n`, timeoutMs: 30_000 });
    if (!r.ok || /error|fail/i.test(r.stderr)) throw new SecretError(`couldn't make Radar's keychain: ${securitySaid(r.stderr, pw)}`);
    run(SECURITY, ["set-keychain-settings", path], { timeoutMs: 30_000 }); // no -t, no -l: it never locks by itself
    writeFileSync(keychainSessionFile(home), `${bootedAt()}\n`);
    return path;
  }
  if (sameBoot(home)) return path;
  const pw = run(SECURITY, ["find-generic-password", "-s", passService(home), "-a", "radar", "-w", loginKeychain()], {
    timeoutMs: 120_000,
  });
  if (!pw.ok)
    throw new SecretError(
      `Radar's keychain is locked and its password couldn't be read from your login keychain (${securitySaid(pw.stderr)}); Radar asks again on its next read`,
    );
  run(SECURITY, ["-i"], { input: `unlock-keychain -p ${q(pw.stdout.replace(/\n$/, ""))} ${q(path)}\n`, timeoutMs: 30_000 });
  writeFileSync(keychainSessionFile(home), `${bootedAt()}\n`);
  return path;
}

/** Whether the item exists: reads its attributes only, which needs no permission and never prompts. */
const keychainHas = (home: Home, name: string, path: string) =>
  run(SECURITY, ["find-generic-password", "-s", service(home), "-a", name, path], { timeoutMs: 30_000 }).ok;

/** The longest line `security -i` takes whole: it reads each command into a fixed buffer, cuts a longer line there
 *  and runs the rest as another command, echoing it (the value) in its error. */
const SECURITY_LINE_BYTES = 4000;
/** A value longer than this is kept as parts (keychainSet). */
export const PART_BYTES = 2048;
/** What the item `<name>` holds when its value is in parts: the parts' generation and count. The parts are the items
 *  `<name>#<gen>.<i>`; a new value's parts are written before the item naming them, so a read never joins two values. */
const PARTS_RE = /^radar-parts:([0-9a-f]{8}):(\d+)$/;
const partName = (name: string, gen: string, i: number) => `${name}#${gen}.${i}`;

/** `value` cut into pieces of at most `max` UTF-8 bytes, never inside a character. */
export function splitValue(value: string, max = PART_BYTES): string[] {
  const parts: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of value) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > max) {
      parts.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += b;
  }
  parts.push(cur);
  return parts;
}

/** The first line of what `security` said, safe to show: it echoes the text it was given in quotes, and that text
 *  can be a secret. */
export function securitySaid(stderr: string, secret = ""): string {
  let line = (stderr.trim().split("\n")[0] ?? "").replace(/"[^"]*"?/g, '"…"');
  for (const piece of secret ? splitValue(secret, 8) : []) if (piece.length >= 8) line = line.split(piece).join("…");
  return line.slice(0, 200) || "no reason given";
}

/** The `security -i` line that stores a value. An item's access list (`-T`) is set only when the item is created:
 *  passing it to an update changes the access list, which macOS confirms with a keychain password prompt, and an
 *  OAuth refresh updates its tokens unattended every time a harness's MCP proxy starts on an expired one. */
export function keychainSetLine(svc: string, name: string, value: string, exists: boolean, keychain: string): string {
  const q = quoteForSecurity;
  const line = exists
    ? `add-generic-password -U -s ${q(svc)} -a ${q(name)} -w ${q(value)} ${q(keychain)}\n`
    : `add-generic-password -s ${q(svc)} -a ${q(name)} -T ${SECURITY} -l ${q(`Radar: ${name}`)} -w ${q(value)} ${q(keychain)}\n`;
  if (Buffer.byteLength(line) > SECURITY_LINE_BYTES)
    throw new SecretError(`the keychain can't take ${name} in one line: its home path is too long; use RADAR_VAULT=file`);
  return line;
}

/** Stores one item (a whole value, a part, or the item naming the parts). */
function keychainPut(home: Home, name: string, value: string, path: string): void {
  const write = (exists: boolean) =>
    run(SECURITY, ["-i"], { input: keychainSetLine(service(home), name, value, exists, path), timeoutMs: 30_000 });
  const exists = keychainHas(home, name, path);
  let r = write(exists);
  // Another process created it between the check and the write: update the one it made.
  if (!exists && /already exists/i.test(r.stderr)) r = write(true);
  if (!r.ok || /error|fail/i.test(r.stderr)) throw new SecretError(`the keychain refused it: ${securitySaid(r.stderr, value)}`);
}

/** An item's stored text, or why it couldn't be read (`status` is security's exit status). */
function keychainRead(home: Home, name: string, path: string): { text: string | null; status: number | null; stderr: string } {
  const r = run(SECURITY, ["find-generic-password", "-s", service(home), "-a", name, "-w", path], { timeoutMs: 30_000 });
  return { text: r.ok ? r.stdout.replace(/\n$/, "") : null, status: r.status, stderr: r.stderr };
}

/** Deletes the parts an item's text names, if it names any. */
function dropParts(home: Home, name: string, text: string | null, path: string): void {
  const m = text ? PARTS_RE.exec(text) : null;
  if (!m) return;
  for (let i = 0; i < Number(m[2]); i++)
    run(SECURITY, ["delete-generic-password", "-s", service(home), "-a", partName(name, m[1] as string, i), path], { timeoutMs: 30_000 });
}

function keychainSet(home: Home, name: string, value: string): void {
  const path = openKeychain(home);
  const before = keychainHas(home, name, path) ? keychainRead(home, name, path).text : null;
  const parts = splitValue(value);
  if (parts.length === 1) keychainPut(home, name, value, path);
  else {
    const gen = randomBytes(4).toString("hex");
    for (const [i, p] of parts.entries()) keychainPut(home, partName(name, gen, i), p, path);
    keychainPut(home, name, `radar-parts:${gen}:${parts.length}`, path);
  }
  dropParts(home, name, before, path);
}

/** security's exit status for an item that isn't there (errSecItemNotFound). */
const NOT_FOUND = 44;
/** Moves every keychain secret Radar's own keychain doesn't hold yet from the login keychain, where values set before
 *  Radar had its own were kept. Reading the login keychain raises a password dialog when it's locked, so only the
 *  person starts this (`radar secret move`). */
export function moveFromLogin(c: { home: Home; db: Db }): { moved: string[]; failed: { name: string; why: string }[] } {
  const path = openKeychain(c.home);
  const moved: string[] = [];
  const failed: { name: string; why: string }[] = [];
  for (const m of listSecrets(c.db)) {
    if (m.source !== "keychain" || keychainHas(c.home, m.name, path)) continue;
    const r = run(SECURITY, ["find-generic-password", "-s", service(c.home), "-a", m.name, "-w", loginKeychain()], { timeoutMs: 120_000 });
    if (!r.ok) {
      failed.push({
        name: m.name,
        why: r.status === NOT_FOUND ? "not in the login keychain either" : securitySaid(r.stderr),
      });
      continue;
    }
    keychainSet(c.home, m.name, r.stdout.replace(/\n$/, ""));
    moved.push(m.name);
  }
  forgetValues();
  return { moved, failed };
}

function keychainGet(c: { home: Home; db: Db }, name: string): { value: string | null; why?: string } {
  const path = openKeychain(c.home);
  const r = keychainRead(c.home, name, path);
  const m = r.text === null ? null : PARTS_RE.exec(r.text);
  if (r.text !== null && !m) return { value: r.text };
  if (m) {
    let value = "";
    for (let i = 0; i < Number(m[2]); i++) {
      const part = keychainRead(c.home, partName(name, m[1] as string, i), path);
      if (part.text === null)
        return { value: null, why: `part ${i + 1} of ${name} is missing from Radar's keychain (radar secret set ${name})` };
      value += part.text;
    }
    return { value };
  }
  if (r.status === NOT_FOUND)
    return {
      value: null,
      why: `${name} isn't in Radar's keychain: if it was set before Radar had its own, run radar secret move once (macOS asks for your login keychain password); else radar secret set ${name}`,
    };
  rmSync(keychainSessionFile(c.home), { force: true }); // locked since (a logout, "lock all"): the next read unlocks it
  return { value: null, why: `Radar's keychain (${path}) refused ${name}: ${securitySaid(r.stderr)}` };
}

/** Removes it, and its parts, from Radar's keychain. A copy left in the login keychain stays: deleting there can
 *  raise a dialog. */
function keychainDelete(home: Home, name: string): void {
  const path = keychainPath(home);
  if (keychainHas(home, name, path)) dropParts(home, name, keychainRead(home, name, path).text, path);
  run(SECURITY, ["delete-generic-password", "-s", service(home), "-a", name, path], { timeoutMs: 30_000 });
}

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
  event(c.db, actor, "secret_set", null, { name, source }); // never the value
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

/** A secret's value, or null when it isn't in the vault or can't be read right now (`why` says which). */
export function readSecret(c: { home: Home; db: Db }, name: string, o: { touch?: boolean } = {}): { value: string | null; why?: string } {
  const m = getMeta(c.db, name);
  if (!m) return { value: null, why: `${name} isn't in Radar's vault (radar secret set ${name})` };
  let value: string | null = null;
  let why: string | undefined;
  if (m.source === "keychain") {
    ({ value, why } = keychainGet(c, name));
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

/** A secret from the vault, else from Radar's own environment. */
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
