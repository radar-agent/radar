// Intercom's REST API, with an access token from a private app in the person's workspace (read from the vault when a
// call is made). Customers' words reach Radar only through `transcript` and `customerText`, with their contact
// details masked; a customer is named by their Intercom id, never by name or email.
import type { Db } from "../../data/db.ts";
import type { Home } from "../../lib/home.ts";
import { redactPersonal } from "../../lib/redact.ts";
import { readSecret } from "../../secrets/vault.ts";
import { ServiceError, setState, stateOf } from "../service.ts";

export const INTERCOM_TOKEN = "INTERCOM_TOKEN";
const SERVICE = { id: "intercom" };
const VERSION = "2.11";

type Vault = { db: Db; home: Home };

/** Where the workspace is hosted: its API's address. */
export const REGIONS: Record<string, string> = {
  us: "https://api.intercom.io",
  eu: "https://api.eu.intercom.io",
  au: "https://api.au.intercom.io",
};

/** What Radar keeps about the workspace (with the service's settings, never a secret). */
export type IntercomState = {
  /** The teammate the token belongs to: replies and notes are written as them. */
  admin: string;
  adminName: string;
  /** The workspace's id (for links) and name. */
  app: string;
  workspace: string;
  region: string;
};

export const intercomState = (db: Db) => stateOf<IntercomState>(db, SERVICE);
export const setIntercomState = (db: Db, p: Partial<IntercomState>) => setState<IntercomState>(db, SERVICE, p);

/** One API call; throws a ServiceError with what Intercom said. */
export async function intercom<T = Record<string, unknown>>(
  v: Vault,
  path: string,
  o: { method?: "GET" | "POST"; body?: unknown; region?: string } = {},
): Promise<T> {
  const token = readSecret(v, INTERCOM_TOKEN).value;
  if (!token) throw new ServiceError("Radar isn't connected to Intercom: radar connect intercom");
  const base = REGIONS[o.region ?? intercomState(v.db).region ?? "us"] ?? REGIONS.us;
  const r = await fetch(`${base}${path}`, {
    method: o.method ?? (o.body ? "POST" : "GET"),
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      "intercom-version": VERSION,
      ...(o.body ? { "content-type": "application/json" } : {}),
    },
    ...(o.body ? { body: JSON.stringify(o.body) } : {}),
  });
  if (r.status === 429) throw new ServiceError("Intercom is limiting Radar's requests: try again in a minute");
  const j = (await r.json().catch(() => ({}))) as T & { type?: string; errors?: { code?: string; message?: string }[] };
  if (!r.ok || j.type === "error.list") {
    const e = j.errors?.[0];
    const why = e?.message ?? e?.code ?? `HTTP ${r.status}`;
    throw new ServiceError(
      `Intercom ${path.split("?")[0]}: ${why}${r.status === 401 ? " (the token was revoked or is wrong: radar connect intercom)" : ""}`,
    );
  }
  return j;
}

export type Author = { type?: string; id?: string; name?: string | null };
export type Part = { id: string; part_type?: string; body?: string | null; created_at: number; author?: Author };
export type Conversation = {
  id: string;
  title?: string | null;
  state?: string;
  created_at: number;
  updated_at: number;
  source?: { id?: string; body?: string | null; author?: Author; subject?: string | null };
  contacts?: { contacts?: { id: string; external_id?: string | null }[] };
  conversation_parts?: { conversation_parts?: Part[] };
};

/** Whether an author is a customer (a user or lead), not the team or a bot. */
export const isCustomer = (a?: Author) => a?.type === "user" || a?.type === "lead" || a?.type === "contact";

/** A conversation's link in Intercom's inbox. */
export const convLink = (app: string | undefined, id: string) => `https://app.intercom.com/a/apps/${app ?? "_"}/conversations/${id}`;

/** A conversation's id, from its id or its link. */
export function convId(ref: string): string | null {
  const m = /conversations?\/(\d+)/.exec(ref) ?? /^#?(\d+)$/.exec(ref.trim());
  return m?.[1] ?? null;
}

/** Intercom's HTML as plain text. */
export function plainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/gi, "$2 ($1)")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** What someone wrote, as a model may read it: plain, with contact details masked. */
export const customerText = (html: string | null | undefined) => redactPersonal(plainText(html ?? ""));

/** Who wrote a part, as Radar shows it: the team by name, a customer by their Intercom id. */
export const who = (a?: Author) =>
  isCustomer(a) ? `customer ${a?.id ?? ""}`.trim() : a?.type === "bot" ? "bot" : `${a?.name ?? "a teammate"} (team)`;

/** Each message in a conversation, oldest first: the opening one, then every part with words in it. */
export function messages(c: Conversation): Part[] {
  const first: Part[] = c.source?.body
    ? [{ id: c.source.id ?? "source", part_type: "comment", body: c.source.body, created_at: c.created_at, author: c.source.author }]
    : [];
  return [...first, ...(c.conversation_parts?.conversation_parts ?? []).filter((p) => p.body?.trim())];
}

/** A conversation as text, its last `last` messages, each with when and who; internal notes marked. */
export function transcript(c: Conversation, last = 30): string {
  const all = messages(c);
  const shown = all.slice(-last);
  const when = (s: number) =>
    Temporal.Instant.fromEpochMilliseconds(s * 1000)
      .toString()
      .slice(0, 16)
      .replace("T", " ");
  const lines = shown.map(
    (p) => `${when(p.created_at)}  ${who(p.author)}${p.part_type === "note" ? ", internal note" : ""}: ${customerText(p.body)}`,
  );
  return [...(all.length > shown.length ? [`(${all.length - shown.length} earlier message(s) not shown)`] : []), ...lines].join("\n");
}
