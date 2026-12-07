// Google's sign-in: OAuth 2.0 for installed apps, with the person's own OAuth client.
//
// Each person uses their own Google Cloud OAuth client (type "Desktop app"): a shared client would need Google's
// verification for Drive scopes. In a Google Workspace an "Internal" consent screen needs no verification, and its
// refresh tokens don't expire after a week as an external app's in testing do.
//
// Google redirects to a one-off listener on 127.0.0.1, and PKCE proves the code came back to the process that asked.
// The client id, client secret and refresh token live in the vault; access tokens are fetched when needed and never
// stored.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Db } from "../../data/db.ts";
import type { Home } from "../../lib/home.ts";
import { readSecret, setSecret } from "../../secrets/vault.ts";
import { ServiceError } from "../service.ts";

export const GOOGLE_SECRETS = {
  clientId: "GOOGLE_CLIENT_ID",
  clientSecret: "GOOGLE_CLIENT_SECRET",
  refresh: "GOOGLE_REFRESH_TOKEN",
} as const;
export const GOOGLE_SCOPES = [
  "openid",
  "email",
  // Drive as the person has it: find, read, create, edit, move, share and trash their files. Covers Docs, Sheets and
  // Slides too, whose APIs accept it.
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events",
];

export class GoogleError extends ServiceError {
  override name = "GoogleError";
}

export type Vault = { home: Home; db: Db };
const b64url = (b: Buffer) => b.toString("base64url");

/** Runs the browser sign-in and stores the refresh token. `open` opens a URL in the person's browser. */
export async function signIn(
  v: Vault,
  actor: string,
  open: (url: string) => void,
  timeoutMs = 5 * 60_000,
): Promise<{ email: string | null }> {
  const id = readSecret(v, GOOGLE_SECRETS.clientId).value;
  const secret = readSecret(v, GOOGLE_SECRETS.clientSecret).value;
  if (!id || !secret) throw new GoogleError("no Google OAuth client yet: radar connect google walks you through making one");
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));

  const { code, redirect } = await new Promise<{ code: string; redirect: string }>((resolve, reject) => {
    const server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname !== "/callback") return void res.writeHead(404).end();
      const ok = u.searchParams.get("state") === state && u.searchParams.get("code");
      res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8" });
      res.end(
        ok
          ? "<p style='font-family:system-ui'>Radar is connected to Google. You can close this tab.</p>"
          : "<p style='font-family:system-ui'>That didn't work; go back to the terminal.</p>",
      );
      clearTimeout(timer);
      server.close();
      if (ok) resolve({ code: u.searchParams.get("code") as string, redirect });
      else reject(new GoogleError(`Google said: ${u.searchParams.get("error") ?? "the sign-in didn't match (state)"}`));
    });
    let redirect = "";
    const timer = setTimeout(() => {
      server.close();
      reject(new GoogleError("no sign-in within five minutes"));
    }, timeoutMs);
    server.listen(0, "127.0.0.1", () => {
      redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`;
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      for (const [k, val] of Object.entries({
        client_id: id,
        redirect_uri: redirect,
        response_type: "code",
        scope: GOOGLE_SCOPES.join(" "),
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
        access_type: "offline",
        prompt: "consent",
      }))
        url.searchParams.set(k, val);
      open(url.toString());
    });
  });

  const tok = await tokenRequest({
    client_id: id,
    client_secret: secret,
    code,
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: redirect,
  });
  if (!tok.refresh_token)
    throw new GoogleError("Google returned no refresh token (remove Radar's access at myaccount.google.com/permissions and connect again)");
  setSecret(v, actor, GOOGLE_SECRETS.refresh, tok.refresh_token);
  return { email: emailOf(tok.id_token) };
}

async function tokenRequest(
  body: Record<string, string>,
): Promise<{ access_token: string; refresh_token?: string; id_token?: string; expires_in: number }> {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const j = (await r.json().catch(() => ({}))) as Record<string, string>;
  if (!r.ok) throw new GoogleError(`Google refused the token request: ${j.error_description ?? j.error ?? r.status}`);
  return j as never;
}

const emailOf = (idToken?: string): string | null => {
  if (!idToken) return null;
  try {
    return (JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString()) as { email?: string }).email ?? null;
  } catch {
    return null;
  }
};

/** A short-lived access token from the stored refresh token (in this process only; never stored or printed). */
export async function accessToken(v: Vault): Promise<string> {
  const id = readSecret(v, GOOGLE_SECRETS.clientId).value;
  const secret = readSecret(v, GOOGLE_SECRETS.clientSecret).value;
  const refresh = readSecret(v, GOOGLE_SECRETS.refresh).value;
  if (!id || !secret || !refresh) throw new GoogleError("Radar isn't connected to Google: radar connect google");
  return (await tokenRequest({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: "refresh_token" })).access_token;
}

/** Google's error for a failed API call, saying what to do when the sign-in predates a scope or an API is off. */
export async function apiError(what: string, r: Response): Promise<GoogleError> {
  const j = (await r.json().catch(() => ({}))) as { error?: { message?: string; status?: string; details?: { reason?: string }[] } };
  const msg = j.error?.message ?? String(r.status);
  const reasons = (j.error?.details ?? []).map((d) => d.reason ?? "").join(" ");
  if (/insufficient.*scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(`${msg} ${reasons}`))
    return new GoogleError(`${what}: Radar's Google sign-in doesn't allow this yet; run radar connect google again to grant it`);
  if (/SERVICE_DISABLED|has not been used in project|is disabled/i.test(`${msg} ${reasons}`))
    return new GoogleError(`${what}: ${msg} (enable it in your Google Cloud project, then try again)`);
  return new GoogleError(`${what}: ${msg}`);
}
