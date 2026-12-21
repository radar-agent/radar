// What's said in Slack, polled: DMs to Radar, mentions of it, replies in threads it's in, and every message in a
// channel it watches. Each goes to Radar's inbound pipeline: what's said to Radar reaches the lead at once (the
// person's words as direction, anyone else's as a request); a watched channel's talk waits for the triage pass.
//
// The cursor is each conversation's newest timestamp read, and each followed thread's. A conversation seen for the
// first time starts from now: Radar doesn't read back through history.
import type { Inbound } from "../../pipelines/pipelines.ts";
import { ServiceError, type Source, type SourceCtx } from "../service.ts";
import {
  type Conversation,
  followThread,
  listAll,
  type Message,
  nameOf,
  permalink,
  plain,
  setSlackState,
  slack,
  slackState,
} from "./api.ts";

type Cursor = { ch: Record<string, string>; th: Record<string, string> };

const said = (m: Message, bot: string) =>
  !!m.user && m.user !== bot && !m.bot_id && (!m.subtype || m.subtype === "thread_broadcast" || m.subtype === "file_share");
const newest = (a: string | undefined, b: string) => (!a || Number(b) > Number(a) ? b : a);

export const slackMessages: Source = {
  id: "messages",
  doc: "DMs to Radar, mentions of it, replies in its threads, and the channels it watches",
  everyMs: 60_000,
  quiet: {
    days: 3,
    hint: "DM Radar in Slack and run radar doctor again a minute later. If your message never arrives: when Radar's page in Slack has Chat and History tabs, it's set up as an AI app, whose chats Radar can't read (api.slack.com/apps → Radar → Agents & AI Apps: turn it off); and App Home → Messages Tab must be on, allowing messages. Mentions reach Radar only in channels it's in (/invite @Radar).",
  },
  async poll(c: SourceCtx, cursor, now) {
    const st = slackState(c.db);
    if (!st.bot) throw new Error("Slack isn't set up yet: radar connect slack");
    const bot = st.bot;
    const cur: Cursor = cursor ? (JSON.parse(cursor) as Cursor) : { ch: {}, th: {} };
    const nowTs = (now / 1000).toFixed(6);
    let found = 0;

    const take = async (conv: Conversation, m: Message, toRadar: boolean, thread?: string) => {
      const im = !!conv.is_im;
      const person = !!st.person && m.user === st.person;
      const link = permalink(st, conv.id, m.ts, thread ?? m.thread_ts);
      const where = im ? "a DM to Radar on Slack" : `#${conv.name ?? conv.id} on Slack`;
      const item: Inbound = {
        service: "slack",
        key: `${conv.id}:${m.ts}`,
        from: { id: m.user as string, name: await nameOf(c, m.user as string), person },
        where,
        link,
        text: await plain(c, m.text ?? ""),
        at: Math.round(Number(m.ts) * 1000),
        toRadar,
        reply: im && person ? "radar slack dm --body <file|->" : `radar slack reply ${link} --body <file|->`,
        meta: { channel: conv.id, ts: m.ts, ...((thread ?? m.thread_ts) ? { thread: thread ?? m.thread_ts } : {}) },
      };
      if (!c.pipes.inbound(item).duplicate) found++;
      if (toRadar) followThread(c.db, conv.id, thread ?? m.thread_ts ?? m.ts, now);
    };

    const convs = (
      await listAll<Conversation>(
        c,
        "conversations.list",
        { types: "public_channel,private_channel,im", exclude_archived: true, limit: 200 },
        "channels",
      )
    ).filter((x) => x.is_im || x.is_member);
    for (const conv of convs) {
      const since = cur.ch[conv.id];
      if (!since) {
        cur.ch[conv.id] = nowTs;
        continue;
      }
      const watched = slackState(c.db).channels?.[conv.id]?.mode === "watch";
      // Slack lists some conversations it won't open (a DM with a deactivated user): skip one, keep reading the rest.
      const h = await slack<{ messages?: Message[] }>(c, "conversations.history", { channel: conv.id, oldest: since, limit: 200 }).catch(
        (e: unknown) => {
          if (e instanceof ServiceError && /: (channel_not_found|not_in_channel)\b/.test(e.message)) return null;
          throw e;
        },
      );
      if (!h) continue;
      const msgs = (h.messages ?? []).filter((m) => said(m, bot)).sort((a, b) => Number(a.ts) - Number(b.ts));
      for (const m of msgs) {
        const toRadar = !!conv.is_im || (m.text ?? "").includes(`<@${bot}>`);
        if (toRadar || watched) await take(conv, m, toRadar);
      }
      for (const m of h.messages ?? []) cur.ch[conv.id] = newest(cur.ch[conv.id], m.ts);
    }

    // Replies in threads Radar is in are said to it.
    const live = Object.entries(slackState(c.db).threads ?? {}).filter(([, until]) => until > now);
    for (const [key] of live) {
      const [channel = "", ts = ""] = key.split(":");
      const conv = convs.find((x) => x.id === channel) ?? { id: channel };
      const since = cur.th[key] ?? ts;
      const r = await slack<{ messages?: Message[] }>(c, "conversations.replies", { channel, ts, oldest: since, limit: 200 });
      for (const m of (r.messages ?? []).filter((x) => x.ts !== ts && Number(x.ts) > Number(since) && said(x, bot)))
        await take(conv, m, true, ts);
      for (const m of r.messages ?? []) cur.th[key] = newest(cur.th[key], m.ts);
    }
    // Threads past their three days are let go (including any this pass started following).
    const threads = Object.fromEntries(Object.entries(slackState(c.db).threads ?? {}).filter(([, until]) => until > now));
    cur.th = Object.fromEntries(Object.entries(cur.th).filter(([k]) => k in threads));
    setSlackState(c.db, { threads });
    return { cursor: JSON.stringify(cur), found };
  },
};
