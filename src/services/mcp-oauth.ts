// Radar's own OAuth sign-in to a hosted MCP server (docs/plans/services.md, section 9), so the sign-in belongs to Radar
// and every harness reaches the server through `radar mcp-proxy` with it: switching harness never asks the person to
// sign in again.
//
//   - Discovery, as MCP's authorization spec has it: the server's 401 names its protected-resource metadata
//     (`WWW-Authenticate: … resource_metadata="…"`), else /.well-known/oauth-protected-resource; that names the
//     authorization server, whose metadata (OAuth's, else OpenID's) gives the endpoints. A server with neither is its
//     own authorization server.
//   - Dynamic client registration on each sign-in (the loopback port changes each time, which RFC 8252 allows), or a
//     client id the person gives; PKCE (S256); `resource` set to the server's URL; the browser comes back to a
//     one-off listener on 127.0.0.1, as Google's sign-in does.
//   - Tokens in the vault, one secret each so the redactor masks each: MCP_<NAME>_ACCESS, MCP_<NAME>_REFRESH and
//     MCP_<NAME>_CLIENT_SECRET when there is one. What isn't secret (client id, token endpoint, expiry) is the
//     service's state.
//   - Refresh near expiry under a machine-wide lock, re-reading the stored token once it's held, so agents running at
//     once spend a refresh token once. A refused refresh marks the service as needing the person: radar mcp login.

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Db } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { withLockAsync } from "../lib/lock.ts";
import { nowMs } from "../lib/time.ts";
import { deleteSecret, getMeta, readSecret, setSecret } from "../secrets/vault.ts";
import { type Service, ServiceError, setState, stateOf } from "./service.ts";

export type Vault = { home: Home; db: Db };
type Fetch = typeof fetch;

export class OAuthError extends ServiceError {}

/** What Radar keeps of a sign-in besides its secrets. */
export type OAuthState = {
  clientId: string;
  tokenEndpoint: string;
  authMethod: "none" | "client_secret_post" | "client_secret_basic";
  resource: string;
  expiresAt: number | null;
  scope: string | null;
  signedInAt: number;
};
type State = { oauth?: OAuthState };

const key = (name: string) => `MCP_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
export const secretNames = (name: string) => ({
  access: `${key(name)}_ACCESS`,
  refresh: `${key(name)}_REFRESH`,
  clientSecret: `${key(name)}_CLIENT_SECRET`,
});

/** Whether Radar holds a sign-in for this server (its refresh token is in the vault). Reads only the vault's names. */
export const radarSignedIn = (db: Db, name: string): boolean => Boolean(getMeta(db, secretNames(name).refresh));
export const oauthState = (db: Db, s: Pick<Service, "id">): OAuthState | null => stateOf<State>(db, s).oauth ?? null;

const b64url = (b: Buffer) => b.toString("base64url");

/** The well-known URL for `suffix` at `base`, with the base's path after it (RFC 8414 / RFC 9728), then at the root. */
const wellKnown = (base: string, suffix: string): string[] => {
  const u = new URL(base);
  const path = u.pathname.replace(/\/$/, "");
  return [...(path ? [`${u.origin}/.well-known/${suffix}${path}`] : []), `${u.origin}/.well-known/${suffix}`];
};

async function firstJson(http: Fetch, urls: string[]): Promise<Record<string, unknown> | null> {
  for (const u of urls) {
    const r = await http(u, { headers: { accept: "application/json" } }).catch(() => null);
    if (r?.ok) {
      const j = (await r.json().catch(() => null)) as Record<string, unknown> | null;
      if (j) return j;
    }
  }
  return null;
}

export type Discovered = {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scopes?: string[];
};

/** The server's authorization endpoints, found the way MCP clients find them. */
export async function discover(url: string, http: Fetch = fetch): Promise<Discovered> {
  const probe = await http(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } }),
  }).catch(() => null);
  const named = /resource_metadata="([^"]+)"/.exec(probe?.headers.get("www-authenticate") ?? "")?.[1];
  const resource = await firstJson(http, named ? [named] : wellKnown(url, "oauth-protected-resource"));
  const issuer = (resource?.authorization_servers as string[] | undefined)?.[0] ?? new URL(url).origin;
  const meta = await firstJson(http, [...wellKnown(issuer, "oauth-authorization-server"), ...wellKnown(issuer, "openid-configuration")]);
  if (!meta?.authorization_endpoint || !meta.token_endpoint)
    throw new OAuthError(`${url} doesn't say how to sign in (no OAuth metadata at ${issuer})`);
  return {
    authorization_endpoint: String(meta.authorization_endpoint),
    token_endpoint: String(meta.token_endpoint),
    ...(meta.registration_endpoint ? { registration_endpoint: String(meta.registration_endpoint) } : {}),
    ...(Array.isArray(resource?.scopes_supported) ? { scopes: resource.scopes_supported as string[] } : {}),
  };
}

type Tokens = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };

async function tokenRequest(
  http: Fetch,
  s: Pick<OAuthState, "tokenEndpoint" | "authMethod" | "clientId">,
  secret: string | null,
  body: Record<string, string>,
): Promise<Tokens> {
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  const form = new URLSearchParams(body);
  if (s.authMethod === "client_secret_basic" && secret)
    headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(s.clientId)}:${encodeURIComponent(secret)}`).toString("base64")}`;
  else {
    form.set("client_id", s.clientId);
    if (s.authMethod === "client_secret_post" && secret) form.set("client_secret", secret);
  }
  const r = await http(s.tokenEndpoint, { method: "POST", headers, body: form });
  const j = (await r.json().catch(() => ({}))) as Record<string, string>;
  if (!r.ok || !j.access_token) {
    const e = new OAuthError(`the sign-in was refused: ${j.error_description ?? j.error ?? r.status}`);
    (e as OAuthError & { refused?: boolean }).refused = r.status === 400 || r.status === 401;
    throw e;
  }
  return j as unknown as Tokens;
}

/** Waits for the browser to come back to a one-off listener on 127.0.0.1 with the code. */
function callback(
  state: string,
  onListen: (redirect: string) => Promise<void>,
  timeoutMs: number,
): Promise<{ code: string; redirect: string }> {
  return new Promise((resolve, reject) => {
    let redirect = "";
    const server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname !== "/callback") return void res.writeHead(404).end();
      const ok = u.searchParams.get("state") === state && u.searchParams.get("code");
      res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8" });
      res.end(
        ok
          ? "<p style='font-family:system-ui'>Radar is signed in. You can close this tab.</p>"
          : "<p style='font-family:system-ui'>That didn't work; go back to the terminal.</p>",
      );
      clearTimeout(timer);
      server.close();
      if (ok) resolve({ code: u.searchParams.get("code") as string, redirect });
      else
        reject(
          new OAuthError(
            `the server said: ${u.searchParams.get("error_description") ?? u.searchParams.get("error") ?? "the sign-in didn't match (state)"}`,
          ),
        );
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new OAuthError("no sign-in within five minutes"));
    }, timeoutMs);
    server.listen(0, "127.0.0.1", () => {
      redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`;
      onListen(redirect).catch((e: unknown) => {
        clearTimeout(timer);
        server.close();
        reject(e);
      });
    });
  });
}

/** Signs Radar in to the hosted server `name` at `url`: the person signs in in their browser (`open` opens the URL).
 *  Stores the tokens; from then on every harness reaches the server through the proxy. */
export async function login(
  v: Vault,
  actor: string,
  s: Pick<Service, "id">,
  url: string,
  open: (url: string) => void,
  o: { fetch?: Fetch; clientId?: string; clientSecret?: string; timeoutMs?: number } = {},
): Promise<OAuthState> {
  const http = o.fetch ?? fetch;
  const found = await discover(url, http);
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));
  let client: { id: string; secret: string | null; method: OAuthState["authMethod"] } | null = o.clientId
    ? { id: o.clientId, secret: o.clientSecret ?? null, method: o.clientSecret ? "client_secret_post" : "none" }
    : null;

  const { code, redirect } = await callback(
    state,
    async (redirectUri) => {
      if (!client) {
        if (!found.registration_endpoint)
          throw new OAuthError(`${url} doesn't let Radar register itself: make an OAuth client there and pass --client-id`);
        const r = await http(found.registration_endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            client_name: "Radar",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          }),
        });
        const j = (await r.json().catch(() => ({}))) as Record<string, string>;
        if (!r.ok || !j.client_id)
          throw new OAuthError(`${url} refused Radar's registration: ${j.error_description ?? j.error ?? r.status}`);
        const method = (j.token_endpoint_auth_method as OAuthState["authMethod"]) ?? (j.client_secret ? "client_secret_basic" : "none");
        client = { id: j.client_id, secret: j.client_secret ?? null, method };
      }
      const u = new URL(found.authorization_endpoint);
      for (const [k, val] of Object.entries({
        response_type: "code",
        client_id: client.id,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
        resource: url,
        ...(found.scopes?.length ? { scope: found.scopes.join(" ") } : {}),
      }))
        u.searchParams.set(k, val);
      open(u.toString());
    },
    o.timeoutMs ?? 5 * 60_000,
  );
  const c = client as unknown as { id: string; secret: string | null; method: OAuthState["authMethod"] };
  const base = { tokenEndpoint: found.token_endpoint, authMethod: c.method, clientId: c.id };
  const tok = await tokenRequest(http, base, c.secret, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirect,
    code_verifier: verifier,
    resource: url,
  });
  const names = secretNames(s.id);
  setSecret(v, actor, names.access, tok.access_token);
  if (tok.refresh_token) setSecret(v, actor, names.refresh, tok.refresh_token);
  else throw new OAuthError(`${url} gave no refresh token, so the sign-in would end within the hour`);
  if (c.secret) setSecret(v, actor, names.clientSecret, c.secret);
  const now = nowMs();
  const kept: OAuthState = {
    ...base,
    resource: url,
    expiresAt: tok.expires_in ? now + tok.expires_in * 1000 : null,
    scope: tok.scope ?? null,
    signedInAt: now,
  };
  setState<State>(v.db, s, { oauth: kept });
  return kept;
}

/** Removes Radar's sign-in: the harness signs in itself again. */
export function logout(v: Vault, actor: string, s: Pick<Service, "id">): boolean {
  const names = secretNames(s.id);
  const had = [names.access, names.refresh, names.clientSecret].map((n) => deleteSecret(v, actor, n)).some(Boolean);
  setState<State>(v.db, s, { oauth: undefined });
  return had;
}

/** How long before expiry an access token is refreshed. */
const EARLY_MS = 60_000;

/** The header that signs a request in, refreshing the access token when it's near expiry. A refused refresh throws,
 *  saying to sign in again. */
export async function oauthHeader(
  v: Vault,
  s: Pick<Service, "id">,
  o: { fetch?: Fetch; force?: boolean; onRefused?: (why: string) => void } = {},
): Promise<Record<string, string>> {
  const names = secretNames(s.id);
  const fresh = () => {
    const st = oauthState(v.db, s);
    const access = readSecret(v, names.access, { touch: true }).value;
    return st && access && (st.expiresAt === null || st.expiresAt - nowMs() > EARLY_MS) ? access : null;
  };
  const now = o.force ? null : fresh();
  if (now) return { Authorization: `Bearer ${now}` };
  return withLockAsync(v.home.root, `mcp-oauth-${s.id}`, async () => {
    // Another process may have refreshed while this one waited.
    const before = readSecret(v, names.access).value;
    const already = fresh();
    if (already && !(o.force && already === before)) return { Authorization: `Bearer ${already}` };
    const st = oauthState(v.db, s);
    const refresh = readSecret(v, names.refresh).value;
    if (!st || !refresh) throw new OAuthError(`Radar isn't signed in to ${s.id}: radar mcp login ${s.id}`);
    let tok: Tokens;
    try {
      tok = await tokenRequest(o.fetch ?? fetch, st, readSecret(v, names.clientSecret).value, {
        grant_type: "refresh_token",
        refresh_token: refresh,
        resource: st.resource,
      });
    } catch (e) {
      if ((e as { refused?: boolean }).refused) {
        const why = `the sign-in to ${s.id} ended (${(e as Error).message}): radar mcp login ${s.id}`;
        o.onRefused?.(why);
        throw new OAuthError(why);
      }
      throw e;
    }
    setSecret(v, "radar", names.access, tok.access_token);
    if (tok.refresh_token && tok.refresh_token !== refresh) setSecret(v, "radar", names.refresh, tok.refresh_token);
    setState<State>(v.db, s, { oauth: { ...st, expiresAt: tok.expires_in ? nowMs() + tok.expires_in * 1000 : null } });
    return { Authorization: `Bearer ${tok.access_token}` };
  });
}
