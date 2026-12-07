// One call to a Google API with the person's access token: JSON in and out (or text, for exports), and Google's error
// turned into one the person can act on. Every Drive, Docs, Sheets, Slides and Calendar call goes through it.
import { accessToken, apiError, type Vault } from "./auth.ts";

export type Call = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Query parameters; undefined ones are left out. */
  query?: Record<string, string | number | boolean | undefined>;
  /** A JSON body. */
  body?: unknown;
  /** A body sent as is, with its content type (an upload). */
  raw?: { type: string; data: string | Uint8Array };
  /** The response as text (an export), not JSON. */
  text?: boolean;
  /** The response as bytes (a download). */
  bytes?: boolean;
  /** The token, when the caller already has one for several calls. */
  token?: string;
};

export async function gapi<T = Record<string, unknown>>(v: Vault, what: string, url: string, o: Call = {}): Promise<T> {
  const u = new URL(url);
  for (const [k, val] of Object.entries(o.query ?? {})) if (val !== undefined) u.searchParams.set(k, String(val));
  const headers: Record<string, string> = { authorization: `Bearer ${o.token ?? (await accessToken(v))}` };
  let body: string | Uint8Array | undefined;
  if (o.raw) {
    headers["content-type"] = o.raw.type;
    body = o.raw.data;
  } else if (o.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(o.body);
  }
  const r = await fetch(u, { method: o.method ?? (body !== undefined ? "POST" : "GET"), headers, ...(body !== undefined ? { body } : {}) });
  if (!r.ok) throw await apiError(what, r);
  if (o.text) return (await r.text()) as T;
  if (o.bytes) return new Uint8Array(await r.arrayBuffer()) as T;
  if (r.status === 204) return {} as T;
  return (await r.json().catch(() => ({}))) as T;
}

export const DRIVE = "https://www.googleapis.com/drive/v3";
export const DOCS = "https://docs.googleapis.com/v1/documents";
export const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
export const SLIDES = "https://slides.googleapis.com/v1/presentations";
export const CALENDAR = "https://www.googleapis.com/calendar/v3";
