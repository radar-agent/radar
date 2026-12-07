// Drive: finding files and reading Google Docs as text.
import { accessToken, GoogleError, type Vault } from "./auth.ts";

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

/** A Google Doc as plain text: one request. */
export async function docText(v: Vault, fileId: string): Promise<string> {
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text/plain`, {
    headers: { authorization: `Bearer ${await accessToken(v)}` },
  });
  if (!r.ok) throw new GoogleError(`Drive export of ${fileId}: ${r.status}`);
  return r.text();
}

export const GDOC = "application/vnd.google-apps.document";

/** A Drive file id from an id or a Docs/Drive URL, or null when `s` reads as a name. */
export function driveId(s: string): string | null {
  const u = s.match(/\/(?:d|folders)\/([\w-]{10,})/) ?? s.match(/[?&]id=([\w-]{10,})/);
  if (u) return u[1] as string;
  return /^[\w-]{25,}$/.test(s) ? s : null;
}
