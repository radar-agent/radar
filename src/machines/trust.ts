// Who a worker machine is, and how it knows it's talking to the hub. All deterministic; no model involved.
//
//   - The hub's certificate: self-signed, made once (openssl), kept in <home>/hub/. Its SHA-256 fingerprint goes in
//     every join code, and a node pins it: a node never talks to anything else, on any network.
//   - A join code (`radar machine add <name>`): the hub's URL, the fingerprint and a one-time secret, good for ten
//     minutes. `radar node join <code>` trades it for the machine's own token.
//   - Tokens: a machine's (every request it makes) and a run's (one ticket, one epoch: what that worker may touch).
//     The hub stores only their SHA-256.
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import * as joinCodes from "../data/tables/join-codes.ts";
import * as machines from "../data/tables/machines.ts";
import * as runTokens from "../data/tables/run-tokens.ts";
import type { Home } from "../lib/home.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";
import { LOCAL } from "./machines.ts";

export class TrustError extends Error {
  override name = "TrustError";
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newSecret = () => randomBytes(24).toString("base64url");
export const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const hubDir = (home: Home) => join(home.root, "hub");

/** The hub's key and certificate, made the first time they're needed (owner-only). */
export function hubCert(home: Home): { key: string; cert: string; fingerprint: string } {
  const dir = hubDir(home);
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  if (!existsSync(key) || !existsSync(cert)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const r = run(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "3650", "-subj", "/CN=radar-hub"],
      { timeoutMs: 60_000, input: "" },
    );
    if (!r.ok) throw new TrustError(`couldn't make the hub's certificate with openssl: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    chmodSync(key, 0o600);
  }
  const pem = readFileSync(cert, "utf8");
  return { key: readFileSync(key, "utf8"), cert: pem, fingerprint: new X509Certificate(pem).fingerprint256 };
}

/** Every address the hub can be reached at (its network interfaces' IPv4 addresses), as URLs. */
export function hubAddresses(port: number): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => `https://${i?.address}:${port}`);
}

/** The URL a join code carries: hubUrl if set, else this machine's first network address. */
export function hubUrl(o: { hubUrl: string; hubPort: number }): string {
  if (o.hubUrl) return o.hubUrl.replace(/\/+$/, "");
  const addr = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  return `https://${addr ?? hostname()}:${o.hubPort}`;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;
const CODE_MS = 10 * 60_000;

/** Adds a worker machine (or renews its pairing) and returns its join code. */
export function addMachine(
  c: { db: Db; home: Home; cfg: { hubUrl: string; hubPort: number } },
  actor: Actor,
  name: string,
): { code: string; url: string; expires: number } {
  if (!NAME.test(name) || name === LOCAL)
    throw new TrustError("a machine's name is short, lowercase letters, digits and dashes (and not local)");
  const now = nowMs();
  const existing = machines.get(c.db, name);
  if (existing && existing.kind !== "node") throw new TrustError(`${name} is this machine`);
  if (!existing) machines.insert(c.db, { name, kind: "node", enabled: 1, labels: [], notes: "", created_at: now, updated_at: now });
  const secret = newSecret();
  const expires = now + CODE_MS;
  joinCodes.insert(c.db, { hash: sha256(secret), machine: name, expires_at: expires });
  const url = hubUrl(c.cfg);
  const { fingerprint } = hubCert(c.home);
  event(c.db, actor, "machine_join_code", null, { machine: name, expires });
  return { code: encodeJoin({ u: url, f: fingerprint, s: secret, m: name }), url, expires };
}

export type JoinCode = { u: string; f: string; s: string; m: string };
export const encodeJoin = (j: JoinCode) => `radar1.${Buffer.from(JSON.stringify(j)).toString("base64url")}`;
export function decodeJoin(code: string): JoinCode {
  const m = /^radar1\.([A-Za-z0-9_-]+)$/.exec(code.trim());
  if (!m) throw new TrustError("that isn't a join code (it starts radar1.)");
  const j = JSON.parse(Buffer.from(m[1] as string, "base64url").toString("utf8")) as JoinCode;
  if (!/^https:\/\//.test(j.u) || !/^[0-9A-F:]{95}$/.test(j.f) || !j.s || !NAME.test(j.m))
    throw new TrustError("the join code is damaged: ask for a new one (radar machine add <name>)");
  return j;
}

/** Trades a join code's secret for the machine's token (once, before it expires). */
export function redeemJoin(db: Db, secret: string): { machine: string; token: string } {
  const row = joinCodes.get(db, sha256(secret));
  if (!row || row.used_at || row.expires_at < nowMs())
    throw new TrustError("this join code is used, expired or unknown: make a new one on the hub (radar machine add <name>)");
  const token = newSecret();
  joinCodes.patch(db, sha256(secret), { used_at: nowMs() });
  machines.patch(db, row.machine, { token_hash: sha256(token), enabled: 1, updated_at: nowMs() });
  event(db, `machine:${row.machine}`, "machine_joined", null, { machine: row.machine });
  return { machine: row.machine, token };
}

/** The machine a token belongs to, or null (a removed machine's token no longer counts). */
export function machineOf(db: Db, token: string | undefined): string | null {
  if (!token) return null;
  return machines.nodeByToken(db, sha256(token));
}

/** Forgets a machine's token: it can't reach the hub again until it joins with a new code. */
export function revokeMachine(db: Db, actor: Actor, name: string): void {
  const changes = machines.patchWhere(db, { name, kind: "node" }, { token_hash: null, enabled: 0, updated_at: nowMs() });
  if (!changes) throw new TrustError(`no worker machine ${name}`);
  runTokens.removeWhere(db, { machine: name });
  event(db, actor, "machine_revoked", null, { machine: name });
}

/** A run's token: one ticket, one epoch, on one machine. */
export function newRunToken(db: Db, ticket: string, epoch: number, machine: string): string {
  const token = newSecret();
  runTokens.insert(db, { hash: sha256(token), ticket, epoch, machine, created_at: nowMs() });
  return token;
}
export function runOf(db: Db, token: string | undefined): { ticket: string; epoch: number; machine: string } | null {
  if (!token) return null;
  return runTokens.runOf(db, sha256(token)) ?? null;
}
