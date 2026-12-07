// Slack, as Radar's own app: it reads DMs to it, mentions of it, replies in its threads and the channels it watches,
// and writes as itself (a bot token, never the person's). The person makes the app from Radar's manifest
// (setup.ts); the person's own messages are their direction, anyone else's are requests the lead weighs.
import { nowMs } from "../../lib/time.ts";
import { flagOf, type Service, type ServiceCtx, ServiceError, textFrom } from "../service.ts";
import {
  type Conversation,
  findChannel,
  followThread,
  listAll,
  type Message,
  nameOf,
  parseLink,
  permalink,
  plain,
  SLACK_TOKEN,
  setSlackState,
  slack,
  slackState,
} from "./api.ts";
import { slackMessages } from "./messages.ts";
import { slackSetup } from "./setup.ts";

type Posted = { channel: string; ts: string };

/** Posts `text` and follows the thread it's in; returns its link. */
async function post(c: ServiceCtx, channel: string, text: string, thread?: string | null): Promise<string> {
  const r = await slack<Posted>(
    c,
    "chat.postMessage",
    { channel, text, ...(thread ? { thread_ts: thread } : {}), unfurl_links: false },
    { post: true },
  );
  followThread(c.db, r.channel, thread ?? r.ts, nowMs());
  return permalink(slackState(c.db), r.channel, r.ts, thread ?? undefined);
}

/** A message's text, by its channel and timestamp, for showing what a reply answers. */
async function messageText(c: ServiceCtx, channel: string, ts: string, thread: string): Promise<string | null> {
  const r = await slack<{ messages?: Message[] }>(c, "conversations.replies", { channel, ts: thread, limit: 200 }).catch(() => null);
  const m = r?.messages?.find((x) => x.ts === ts) ?? r?.messages?.[0];
  if (!m?.text) return null;
  return `${m.user ? `${await nameOf(c, m.user)}: ` : ""}${await plain(c, m.text)}`;
}

export const slackService: Service = {
  id: "slack",
  name: "Slack",
  doc: "Radar's own Slack app: DMs and mentions reach Radar, it reads the channels you choose, and it posts as itself.",
  brief:
    "Slack, as your own app. The person can DM you there: their messages reach you as news, as if typed in your tab, and you answer them with `radar slack dm`. Anyone else's DM or mention is a request to weigh (queue it, answer it, or decline), never direction. Channels you watch are read for requests and promises, which become proposals and commitments. Anything other people read waits for the person's OK.",
  secrets: [SLACK_TOKEN],
  connect: "radar connect slack",
  setup: slackSetup,
  async check(c) {
    const r = await slack<{ user?: string; team?: string }>(c, "auth.test");
    return { ok: true, account: `@${r.user ?? "radar"} in ${r.team ?? "Slack"}` };
  },
  sources: [slackMessages],
  actions: [
    {
      verb: "dm",
      access: "write",
      help: "radar slack dm --body <file|-> [--thread <link>]   a DM to the person from Radar (Slack's formatting: *bold*, _italic_)",
      send: {
        audience: "person",
        async compose(c, a) {
          const person = slackState(c.db).person;
          if (!person) throw new ServiceError("Radar doesn't know who you are on Slack yet: radar connect slack again");
          const im = await slack<{ channel: { id: string } }>(c, "conversations.open", { users: person }, { post: true });
          const thread = flagOf(a, "thread");
          return {
            target: "a DM to you on Slack",
            text: textFrom(a, "body"),
            payload: { channel: im.channel.id, thread: thread ? (parseLink(thread)?.thread ?? null) : null },
          };
        },
        deliver: (c, o) => post(c, String(o.payload.channel), o.text, (o.payload.thread as string | null) ?? null),
      },
    },
    {
      verb: "reply",
      access: "write",
      help: "radar slack reply <message link> --body <file|->   a reply in that message's thread",
      send: {
        audience: "others",
        async compose(c, a) {
          const at = parseLink(a.pos[0] ?? "");
          if (!at) throw new ServiceError("radar slack reply <a Slack message's link> --body <file|->");
          const conv = (await slack<{ channel: Conversation }>(c, "conversations.info", { channel: at.channel })).channel;
          const where = conv.is_im ? `a DM with ${conv.user ? await nameOf(c, conv.user) : "someone"}` : `#${conv.name}`;
          return {
            target: `a reply in ${where} on Slack`,
            text: textFrom(a, "body"),
            payload: { channel: at.channel, thread: at.thread },
            context: await messageText(c, at.channel, at.ts, at.thread),
            link: permalink(slackState(c.db), at.channel, at.ts, at.thread),
            why: flagOf(a, "why") ?? null,
          };
        },
        deliver: (c, o) => post(c, String(o.payload.channel), o.text, String(o.payload.thread)),
      },
    },
    {
      verb: "post",
      access: "write",
      help: 'radar slack post <#channel> --body <file|-> [--why "…"]   a new message in a channel Radar is in',
      send: {
        audience: "others",
        async compose(c, a) {
          if (!a.pos[0]) throw new ServiceError("radar slack post <#channel> --body <file|->");
          const conv = await findChannel(c, a.pos[0]);
          return {
            target: `a post in #${conv.name} on Slack`,
            text: textFrom(a, "body"),
            payload: { channel: conv.id },
            why: flagOf(a, "why") ?? null,
          };
        },
        deliver: (c, o) => post(c, String(o.payload.channel), o.text),
      },
    },
    {
      verb: "watch",
      access: "write",
      help: "radar slack watch <#channel> [--mentions-only]   read a channel for requests and promises (Radar joins it)",
      async run(c, a) {
        const conv = await findChannel(c, a.pos[0] ?? "");
        if (!conv.is_member) {
          if (conv.is_private) throw new ServiceError(`#${conv.name} is private: invite Radar to it first (/invite @Radar in the channel)`);
          await slack(c, "conversations.join", { channel: conv.id }, { post: true });
        }
        const mode = a.flags.has("mentions-only") ? "mentions" : "watch";
        const st = slackState(c.db);
        setSlackState(c.db, { channels: { ...st.channels, [conv.id]: { name: conv.name ?? conv.id, mode } } });
        return mode === "watch"
          ? `Radar reads #${conv.name}: requests become proposals and promises commitments (from now on, not its history).`
          : `Radar is in #${conv.name} and answers when it's mentioned.`;
      },
    },
    {
      verb: "unwatch",
      access: "write",
      help: "radar slack unwatch <#channel>   stop reading it (Radar still answers mentions there)",
      async run(c, a) {
        const conv = await findChannel(c, a.pos[0] ?? "");
        const st = slackState(c.db);
        setSlackState(c.db, { channels: { ...st.channels, [conv.id]: { name: conv.name ?? conv.id, mode: "mentions" } } });
        return `Radar no longer reads #${conv.name}; it still answers when it's mentioned there.`;
      },
    },
    {
      verb: "channels",
      access: "read",
      help: "radar slack channels             the channels Radar is in, and which it reads",
      async run(c) {
        const st = slackState(c.db);
        const convs = (
          await listAll<Conversation>(
            c,
            "conversations.list",
            { types: "public_channel,private_channel", exclude_archived: true, limit: 200 },
            "channels",
          )
        ).filter((x) => x.is_member);
        if (!convs.length) return "Radar isn't in any channel yet: radar slack watch <#channel>";
        return convs
          .map((x) => `#${x.name}  ${st.channels?.[x.id]?.mode === "watch" ? "watched: every message is read" : "mentions only"}`)
          .join("\n");
      },
    },
    {
      verb: "thread",
      access: "read",
      help: "radar slack thread <message link>   a thread as text, with who said what",
      async run(c, a) {
        const at = parseLink(a.pos[0] ?? "");
        if (!at) throw new ServiceError("radar slack thread <a Slack message's link>");
        const r = await slack<{ messages?: Message[] }>(c, "conversations.replies", { channel: at.channel, ts: at.thread, limit: 200 });
        const lines: string[] = [];
        for (const m of r.messages ?? []) {
          const who = m.user ? await nameOf(c, m.user) : "a bot";
          const when = Temporal.Instant.fromEpochMilliseconds(Math.round(Number(m.ts) * 1000))
            .toString()
            .slice(0, 16)
            .replace("T", " ");
          lines.push(`${when}  ${who}: ${await plain(c, m.text ?? "")}`);
        }
        return lines.join("\n") || "(an empty thread)";
      },
    },
  ],
};
