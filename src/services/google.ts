// Google, for meeting notes (Drive) and the calendar: the round trip the services plan proves first.
//
// Each person uses their own Google Cloud OAuth client (type "Desktop app"): a client shared by everyone who installs
// Radar would need Google's verification for Drive scopes. In a Google Workspace, make the consent screen "Internal":
// no verification, and refresh tokens don't expire after a week as they do for an external app in testing.
//
// Sign-in is OAuth 2.0 for installed apps: the browser opens Google's consent page, Google redirects to a one-off
// listener on 127.0.0.1 (loopback), and PKCE proves the code came back to the same process that asked. The client id
// and secret (not a real secret for a desktop app, but kept in the vault anyway) and the refresh token live in the
// vault; access tokens are fetched when needed and never stored.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Db } from "../data/db.ts";
import { sourceOfDriveFile } from "../data/queries/services.ts";
import { ingest } from "../ingest/ingest.ts";
import type { Home } from "../lib/home.ts";
import { readSecret, setSecret } from "../secrets/vault.ts";
import type { Service as ServiceDef, Source as SourceDef } from "./service.ts";

export const GOOGLE_SECRETS = {
  clientId: "GOOGLE_CLIENT_ID",
  clientSecret: "GOOGLE_CLIENT_SECRET",
  refresh: "GOOGLE_REFRESH_TOKEN",
} as const;
export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
];

export class GoogleError extends Error {
  override name = "GoogleError";
}

type Vault = { home: Home; db: Db };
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

export type DriveFile = { id: string; name: string; modifiedTime: string; mimeType: string; webViewLink?: string };

/** Recent Gemini meeting notes in Drive: one request. */
export async function recentMeetingNotes(v: Vault, o: { since?: string; limit?: number } = {}): Promise<DriveFile[]> {
  const q = [
    "trashed = false",
    "(name contains 'Notes by Gemini' or name contains 'Transcript')",
    o.since ? `modifiedTime > '${o.since}'` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const url = new URL("https://www.googleapis.com/drive/v3/files");
  for (const [k, val] of Object.entries({
    q,
    orderBy: "modifiedTime desc",
    pageSize: String(o.limit ?? 10),
    fields: "files(id,name,modifiedTime,mimeType,webViewLink)",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
    corpora: "allDrives",
  }))
    url.searchParams.set(k, val);
  const r = await fetch(url, { headers: { authorization: `Bearer ${await accessToken(v)}` } });
  const j = (await r.json().catch(() => ({}))) as { files?: DriveFile[]; error?: { message?: string } };
  if (!r.ok) throw new GoogleError(`Drive: ${j.error?.message ?? r.status}`);
  return j.files ?? [];
}

// ------------------------------------------------------------------------------------------- the service
const SETTLE_MS = 15 * 60_000; // Gemini keeps writing a meeting's notes for a while after it ends
const BACKFILL_DAYS = 7; // the first poll reaches back this far

/** A Google Doc as plain text: one request. */
export async function docText(v: Vault, fileId: string): Promise<string> {
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text/plain`, {
    headers: { authorization: `Bearer ${await accessToken(v)}` },
  });
  if (!r.ok) throw new GoogleError(`Drive export of ${fileId}: ${r.status}`);
  return r.text();
}

/** "The Daily Developer - 2026/11/27 09:26 PDT - Notes by Gemini" → "The Daily Developer". */
export const meetingTitle = (name: string) =>
  name
    .replace(/\s+-\s+Notes by Gemini\s*$/i, "")
    .replace(/\s+-\s+\d{4}\/\d{2}\/\d{2}\s+\d{1,2}:\d{2}(\s+[A-Z]{2,4})?\s*$/, "")
    .trim() || name;

const driveMeetings: SourceDef = {
  id: "drive-meetings",
  doc: "Gemini meeting notes in Google Drive, into the meeting pipeline (commitments, decisions, what was learned)",
  everyMs: 60 * 60_000, // hourly, in working hours only (config serviceHours)
  async poll(c, cursor, now) {
    const v = { home: c.home, db: c.db };
    const since = cursor ?? Temporal.Instant.fromEpochMilliseconds(now - BACKFILL_DAYS * 86_400_000).toString();
    const files = (await recentMeetingNotes(v, { since, limit: 50 })).filter((f) => f.mimeType === "application/vnd.google-apps.document");
    const settled = files
      .filter((f) => now - Temporal.Instant.from(f.modifiedTime).epochMilliseconds > SETTLE_MS)
      .sort((a, b) => a.modifiedTime.localeCompare(b.modifiedTime));
    let found = 0;
    let next = cursor;
    for (const f of settled) {
      const seen = sourceOfDriveFile(c.db, f.id);
      if (!seen) {
        const text = await docText(v, f.id);
        const r = ingest(
          { ...c, actor: "agent:ingester" },
          {
            text,
            name: `${f.name}.txt`,
            title: meetingTitle(f.name),
            meta: { drive: f.id, url: f.webViewLink ?? null, from: "google-drive" },
          },
        );
        if (!r.duplicate) found++;
      }
      next = f.modifiedTime;
    }
    return {
      cursor: next,
      found,
      note: settled.length < files.length ? `${files.length - settled.length} still being written` : undefined,
    };
  },
};

/** Google as a Radar service: connected when the vault holds a client and a sign-in. */
export const googleService: ServiceDef = {
  id: "google",
  name: "Google",
  doc: "Meeting notes in Drive and the calendar, read-only, through your own OAuth client.",
  secrets: [GOOGLE_SECRETS.clientId, GOOGLE_SECRETS.clientSecret, GOOGLE_SECRETS.refresh],
  connect: "radar connect google",
  async check(c) {
    const r = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: `Bearer ${await accessToken({ home: c.home, db: c.db })}` },
    });
    const j = (await r.json().catch(() => ({}))) as { email?: string };
    return r.ok ? { ok: true, account: j.email ?? null } : { ok: false, why: `Google: ${r.status}` };
  },
  sources: [driveMeetings],
};
