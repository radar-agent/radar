// Radar's own OAuth sign-in to a hosted MCP server (src/services/mcp-oauth.ts), against a fake server that is its own
// authorization server: discovery from the 401's resource_metadata, dynamic registration, PKCE through the browser's
// round trip to the loopback listener, tokens kept in the vault, a refresh near expiry, a refused refresh that says to
// sign in again; and, once signed in, the server reaches every harness with Radar's sign-in instead of the harness's.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import { claudeServer, type McpServerSpec } from "../src/harness/mcp.ts";
import { loadConfig, patchConfig } from "../src/lib/config.ts";
import { consoleLogger } from "../src/lib/log.ts";
import { BIN } from "../src/lib/self.ts";
import { readSecret } from "../src/secrets/vault.ts";
import { customService } from "../src/services/custom.ts";
import { allServices } from "../src/services/index.ts";
import { discover, login, logout, oauthHeader, oauthState, radarSignedIn, secretNames } from "../src/services/mcp-oauth.ts";
import { mcpServers } from "../src/services/service.ts";
import { type World, world } from "./helpers.ts";

let w: World;
beforeEach(() => {
  w = world();
});
afterEach(() => w.cleanup());

const body = (req: IncomingMessage) =>
  new Promise<string>((done) => {
    let s = "";
    req.on("data", (c) => {
      s += c;
    });
    req.on("end", () => done(s));
  });

/** A hosted MCP server that is its own OAuth server. `expiresIn` is what each token lasts, in seconds. */
async function fakeOAuthServer(o: { expiresIn?: number } = {}) {
  const codes = new Map<string, { challenge: string; redirect: string }>();
  const seen = { registered: 0, refreshed: 0, refuseRefresh: false, resource: "" };
  let n = 0;
  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", base);
    const json = (status: number, j: unknown, h: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...h });
      res.end(JSON.stringify(j));
    };
    if (u.pathname === "/mcp") {
      const auth = req.headers.authorization ?? "";
      if (!auth.startsWith("Bearer at-")) {
        await body(req);
        return json(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${base}/meta/resource"` });
      }
      return json(200, { jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "fake-wiki" } } });
    }
    if (u.pathname === "/meta/resource")
      return json(200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["read"] });
    if (u.pathname === "/.well-known/oauth-authorization-server")
      return json(200, {
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
      });
    if (u.pathname === "/register") {
      seen.registered++;
      const r = JSON.parse(await body(req)) as { redirect_uris: string[] };
      return json(201, { client_id: "client-1", redirect_uris: r.redirect_uris, token_endpoint_auth_method: "none" });
    }
    if (u.pathname === "/authorize") {
      // The person signs in and approves: back to Radar's listener with a code.
      const code = `code-${++n}`;
      codes.set(code, { challenge: u.searchParams.get("code_challenge") ?? "", redirect: u.searchParams.get("redirect_uri") ?? "" });
      seen.resource = u.searchParams.get("resource") ?? "";
      res.writeHead(302, { location: `${u.searchParams.get("redirect_uri")}?code=${code}&state=${u.searchParams.get("state")}` });
      return res.end();
    }
    if (u.pathname === "/token") {
      const f = new URLSearchParams(await body(req));
      if (f.get("grant_type") === "authorization_code") {
        const c = codes.get(f.get("code") ?? "");
        const ok =
          c &&
          createHash("sha256")
            .update(f.get("code_verifier") ?? "")
            .digest("base64url") === c.challenge &&
          c.redirect === f.get("redirect_uri");
        if (!ok) return json(400, { error: "invalid_grant" });
        return json(200, { access_token: `at-${++n}`, refresh_token: "rt-1", expires_in: o.expiresIn ?? 3600 });
      }
      if (seen.refuseRefresh || f.get("refresh_token") !== "rt-1")
        return json(400, { error: "invalid_grant", error_description: "refresh token revoked" });
      seen.refreshed++;
      return json(200, { access_token: `at-${++n}`, expires_in: 3600 });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url: `${base}/mcp`, seen, close: () => server.close() };
}

/** The person's browser: follows the authorize URL's redirect back to Radar's listener. */
const browser = (url: string) => {
  void fetch(url, { redirect: "follow" }).catch(() => {});
};

test("mcp oauth: discovery follows the 401's resource metadata to the authorization server", async () => {
  const s = await fakeOAuthServer();
  try {
    const d = await discover(s.url);
    assert.ok(
      d.authorization_endpoint.endsWith("/authorize") &&
        d.token_endpoint.endsWith("/token") &&
        d.registration_endpoint?.endsWith("/register"),
    );
    assert.deepEqual(d.scopes, ["read"]);
  } finally {
    s.close();
  }
});

test("mcp oauth: radar signs in once, keeps the tokens in the vault, and every harness gets the server with its sign-in", async () => {
  const s = await fakeOAuthServer();
  try {
    patchConfig(w.home, { mcpServers: [{ name: "wiki", url: s.url, auth: "oauth" }] });
    const cfg = loadConfig(w.home);
    const svc = customService(cfg.mcpServers[0] as never);
    const v = { home: w.home, db: w.db };
    assert.deepEqual(
      mcpServers(w.db, allServices(cfg), "lead").wiki,
      { url: s.url, auth: "radar" },
      "not signed in yet: still Radar's sign-in, never the harness's",
    );

    const st = await login(v, "human:me", svc, s.url, browser);
    assert.equal(s.seen.registered, 1);
    assert.equal(s.seen.resource, s.url, "the token is asked for this server");
    assert.equal(st.clientId, "client-1");
    assert.ok(radarSignedIn(w.db, "wiki"));
    assert.equal(readSecret(v, secretNames("wiki").refresh).value, "rt-1", "the refresh token is a secret in the vault");
    assert.doesNotMatch(JSON.stringify(oauthState(w.db, svc)), /at-|rt-/, "no token in the service's state");

    const lead = mcpServers(w.db, allServices(cfg), "lead");
    assert.deepEqual(lead.wiki, { url: s.url, auth: "radar" }, "signed in: the same server, so a running session needs no change");
    assert.deepEqual(claudeServer("wiki", lead.wiki as McpServerSpec), {
      type: "stdio",
      command: process.execPath,
      args: [BIN, "mcp-proxy", "wiki"],
    });
    assert.match((await oauthHeader(v, svc)).Authorization ?? "", /^Bearer at-/);
    assert.deepEqual(await svc.check?.({ ...v, cfg, log: consoleLogger("t", "off"), actor: "human:me" } as never), {
      ok: true,
      account: "fake-wiki, signed in by Radar",
    });

    assert.equal(logout(v, "human:me", svc), true);
    assert.ok(!radarSignedIn(w.db, "wiki"));
    assert.deepEqual(mcpServers(w.db, allServices(cfg), "lead").wiki, { url: s.url, auth: "radar" }, "signed out: still Radar's");
  } finally {
    s.close();
  }
});

test("mcp oauth: near expiry the token is refreshed once, even when asked at once; a refused refresh says to sign in again", async () => {
  const s = await fakeOAuthServer({ expiresIn: 30 });
  try {
    const svc = { id: "wiki" };
    const v = { home: w.home, db: w.db };
    await login(v, "human:me", svc, s.url, browser);
    const [a, b, c] = await Promise.all([oauthHeader(v, svc), oauthHeader(v, svc), oauthHeader(v, svc)]);
    assert.equal(s.seen.refreshed, 1, "a token within a minute of expiry is refreshed, by one of them");
    assert.equal(a.Authorization, b.Authorization);
    assert.equal(b.Authorization, c.Authorization);
    await oauthHeader(v, svc);
    assert.equal(s.seen.refreshed, 1, "the new one lasts an hour");
    await oauthHeader(v, svc, { force: true });
    assert.equal(s.seen.refreshed, 2, "after a 401 it is refreshed now");

    s.seen.refuseRefresh = true;
    let told = "";
    await assert.rejects(
      oauthHeader(v, svc, { force: true, onRefused: (why) => (told = why) }),
      /the sign-in to wiki ended .*radar mcp login wiki/,
    );
    assert.match(told, /refresh token revoked/);
  } finally {
    s.close();
  }
});
