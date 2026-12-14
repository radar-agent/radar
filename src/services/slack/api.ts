// Slack's Web API, as Radar's own app: its bot token from the vault, read when a call is made and never stored
// elsewhere. Reads are GETs; writes are JSON POSTs.
import type { Db } from "../../data/db.ts";
import type { Home } from "../../lib/home.ts";
import { getMeta, readSecret } from "../../secrets/vault.ts";
import { ServiceError, setState, stateOf } from "../service.ts";

export const SLACK_TOKEN = "SLACK_BOT_TOKEN";
export const SERVICE = { id: "slack" };

type Vault = { db: Db; home: Home };
type Params = Record<string, string | number | boolean | undefined>;

/** What Radar keeps about its Slack workspace (with the service's settings, never a secret). */
export type SlackState = {
  /** Radar's bot user, its name, the workspace and its URL (https://acme.slack.com/). */
  bot: string;
  botName: string;
  team: string;
  url: string;
  /** The person's Slack user id: what they say is their direction, not a request. */
  person: string | null;
  /** Channels Radar reads: watch (every message, for triage) or mentions (only what's said to it). */
  channels: Record<string, { name: string; mode: "watch" | "mentions" }>;
  /** Threads Radar is in (`<channel>:<ts>`), until when replies there are read as said to it. */
  threads: Record<string, number>;
  /** Display names by user id. */
  names: Record<string, string>;
};

export const slackState = (db: Db) => stateOf<SlackState>(db, SERVICE);
export const setSlackState = (db: Db, p: Partial<SlackState>) => setState<SlackState>(db, SERVICE, p);

/** One Web API call; throws a ServiceError with what Slack said (and the scope it wants, when that's why). */
export async function slack<T = Record<string, unknown>>(
  v: Vault,
  method: string,
  params: Params = {},
  o: { post?: boolean } = {},
): Promise<T> {
  const { value: token, why } = readSecret(v, SLACK_TOKEN);
  if (!token)
    throw new ServiceError(
      getMeta(v.db, SLACK_TOKEN) && why ? `Slack's token can't be read: ${why}` : "Radar isn't connected to Slack: radar connect slack",
    );
  const url = new URL(`https://slack.com/api/${method}`);
  let init: RequestInit = { headers: { authorization: `Bearer ${token}` } };
  if (o.post)
    init = {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify(params),
    };
  else for (const [k, val] of Object.entries(params)) if (val !== undefined) url.searchParams.set(k, String(val));
  const r = await fetch(url, init);
  if (r.status === 429)
    throw new ServiceError(`Slack is limiting Radar's requests (try again in ${r.headers.get("retry-after") ?? "a minute"}s)`);
  const j = (await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }))) as { ok: boolean; error?: string; needed?: string };
  if (!j.ok)
    throw new ServiceError(
      `Slack ${method}: ${j.error ?? r.status}${j.needed ? ` (Radar's Slack app needs the ${j.needed} scope: add it under OAuth & Permissions and reinstall)` : ""}`,
    );
  return j as T;
}

export type Conversation = { id: string; name?: string; is_im?: boolean; is_member?: boolean; is_private?: boolean; user?: string };
export type Message = { ts: string; user?: string; bot_id?: string; text?: string; subtype?: string; thread_ts?: string };

/** Every page of a list call. */
export async function listAll<T>(v: Vault, method: string, params: Params, key: string): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  do {
    const j = await slack<Record<string, unknown> & { response_metadata?: { next_cursor?: string } }>(v, method, { ...params, cursor });
    out.push(...((j[key] as T[] | undefined) ?? []));
    cursor = j.response_metadata?.next_cursor || undefined;
  } while (cursor);
  return out;
}

/** A message's link: https://acme.slack.com/archives/C123/p1700000000123456, in its thread when it's a reply. */
export function permalink(st: Partial<SlackState>, channel: string, ts: string, thread?: string): string {
  const base = `${st.url ?? "https://slack.com/"}archives/${channel}/p${ts.replace(".", "")}`;
  return thread && thread !== ts ? `${base}?thread_ts=${thread}&cid=${channel}` : base;
}

/** The channel and message a Slack link names, and the thread it's in (the message itself when it isn't a reply). */
export function parseLink(link: string): { channel: string; ts: string; thread: string } | null {
  const m = /\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})/.exec(link);
  if (!m) return null;
  const ts = `${m[2]}.${m[3]}`;
  const thread = /[?&]thread_ts=(\d+\.\d+)/.exec(link)?.[1] ?? ts;
  return { channel: m[1] as string, ts, thread };
}

/** A user's display name, asked of Slack once and kept. */
export async function nameOf(v: Vault, id: string): Promise<string> {
  const st = slackState(v.db);
  const known = st.names?.[id];
  if (known) return known;
  const u = await slack<{ user?: { real_name?: string; name?: string; profile?: { display_name?: string; real_name?: string } } }>(
    v,
    "users.info",
    {
      user: id,
    },
  ).catch(() => null);
  const name = u?.user?.profile?.display_name || u?.user?.profile?.real_name || u?.user?.real_name || u?.user?.name || id;
  setSlackState(v.db, { names: { ...st.names, [id]: name } });
  return name;
}

/** Slack's markup as plain text: mentions and channels by name, links as their label and address. */
export async function plain(v: Vault, text: string): Promise<string> {
  let out = text;
  for (const id of new Set([...text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1] as string)))
    out = out.replaceAll(new RegExp(`<@${id}(?:\\|[^>]*)?>`, "g"), `@${await nameOf(v, id)}`);
  return out
    .replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1")
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** A channel by its name (`#support` or `support`) or id, among those Radar can see. */
export async function findChannel(v: Vault, ref: string): Promise<Conversation> {
  const want = ref.replace(/^#/, "");
  if (/^[CG][A-Z0-9]{6,}$/.test(want)) {
    const j = await slack<{ channel: Conversation }>(v, "conversations.info", { channel: want });
    return j.channel;
  }
  const all = await listAll<Conversation>(
    v,
    "conversations.list",
    { types: "public_channel,private_channel", exclude_archived: true, limit: 200 },
    "channels",
  );
  const c = all.find((x) => x.name === want);
  if (!c) throw new ServiceError(`no channel #${want} that Radar can see (for a private one, invite Radar to it first: /invite @Radar)`);
  return c;
}

/** Notes that replies in a thread are said to Radar, for three days. */
export function followThread(db: Db, channel: string, ts: string, now: number): void {
  const st = slackState(db);
  const live = Object.fromEntries(Object.entries(st.threads ?? {}).filter(([, until]) => until > now));
  setSlackState(db, { threads: { ...live, [`${channel}:${ts}`]: now + 3 * 86_400_000 } });
}
