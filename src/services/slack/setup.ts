// `radar connect slack`: the person makes Radar's app in their workspace from Radar's manifest (Slack fills the form
// in from a link), installs it, and pastes its bot token. Radar then learns who it is there and who the person is.
import { nowMs } from "../../lib/time.ts";
import { setSecret } from "../../secrets/vault.ts";
import { type ServiceCtx, ServiceError, type SetupIO } from "../service.ts";
import { SLACK_TOKEN, setSlackState, slack, slackState } from "./api.ts";

/** Radar's Slack app: a bot that reads DMs, mentions and the channels it's in, and writes as itself. */
export const MANIFEST = {
  display_information: {
    name: "Radar",
    description: "Your agent: DM it, mention it, or let it read a channel for requests.",
  },
  features: {
    bot_user: { display_name: "Radar", always_online: true },
    app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
  },
  oauth_config: {
    scopes: {
      bot: [
        "app_mentions:read",
        "channels:history",
        "channels:join",
        "channels:read",
        "chat:write",
        "groups:history",
        "groups:read",
        "im:history",
        "im:read",
        "im:write",
        "users:read",
        "users:read.email",
      ],
    },
  },
  settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
};

export const manifestUrl = () => `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(MANIFEST))}`;

export async function slackSetup(c: ServiceCtx, io: SetupIO): Promise<string> {
  if (!io.interactive) throw new ServiceError("run this in a terminal: it asks for the app's token");
  io.say(`Radar talks in Slack as its own app, made in your workspace from Radar's manifest (about two minutes):

  1. The page opening now makes the app with Radar's name and permissions filled in: pick your workspace, then Create.
  2. Install to Workspace, and allow it.
  3. OAuth & Permissions: copy the Bot User OAuth Token (it starts xoxb-).
`);
  io.open(manifestUrl());
  io.say(`If it doesn't open: ${manifestUrl()}\n`);
  const token = io.ask("Bot User OAuth Token", true).trim();
  if (!token.startsWith("xoxb-")) throw new ServiceError("that isn't a bot token (they start xoxb-): copy it from OAuth & Permissions");
  setSecret(c, c.actor, SLACK_TOKEN, token);
  const me = await slack<{ user_id: string; user: string; team: string; url: string }>(c, "auth.test");
  const email = io.ask("Your email in Slack (so Radar knows your messages are yours)").trim();
  const you = email
    ? await slack<{ user?: { id: string } }>(c, "users.lookupByEmail", { email }).catch(() => ({ user: undefined }))
    : { user: undefined };
  setSlackState(c.db, {
    bot: me.user_id,
    botName: me.user,
    team: me.team,
    url: me.url,
    person: you.user?.id ?? slackState(c.db).person ?? null,
    channels: slackState(c.db).channels ?? {},
  });
  const heard =
    you.user && /^y?$/i.test(io.ask("Check that Radar hears your DMs now? It waits up to two minutes for one [Y/n]").trim())
      ? await hearsYou(c, io, you.user.id)
      : null;
  return [
    `Connected to ${me.team} as @${me.user}.${you.user ? "" : " Radar couldn't find you by that email, so your messages count as anyone's until you run radar connect slack again."}`,
    ...(heard === false ? [NOT_HEARD] : heard ? ["Radar heard your DM."] : []),
    "DM it, or mention it in a channel it's in; it reads Slack every minute in your working hours while the conductor runs.",
    "To have it read a channel for requests and promises: radar slack watch #channel (or tell Radar which).",
    "It posts where others read only with your OK, in your inbox.",
  ].join("\n");
}

/** What to check when a DM to Radar never arrives. */
export const NOT_HEARD = [
  "Radar didn't see your DM. Check the app at api.slack.com/apps → Radar:",
  "  - Agents & AI Apps: off. With it on, Radar's page in Slack has Chat and History tabs, and what you type there is a thread Radar can't read.",
  '  - App Home → Messages Tab: on, with "Allow users to send Slash commands and messages from the messages tab" ticked.',
  "Reinstall the app if Slack asks, then DM Radar again: radar doctor says whether anything reached it.",
].join("\n");

const TRY_MS = 120_000;
const EVERY_MS = 5_000;

/** Waits up to two minutes for the person's DM to Radar (a message of their own, not a reply in a thread); true when
 *  one came. */
async function hearsYou(c: ServiceCtx, io: SetupIO, person: string): Promise<boolean> {
  const im = await slack<{ channel: { id: string } }>(c, "conversations.open", { users: person }, { post: true });
  const since = (nowMs() / 1000).toFixed(6);
  io.say("DM Radar in Slack now: anything at all, in its Messages tab. Waiting…\n");
  for (let waited = 0; waited < TRY_MS; waited += EVERY_MS) {
    await new Promise((r) => setTimeout(r, EVERY_MS));
    const h = await slack<{ messages?: { user?: string; ts: string; thread_ts?: string }[] }>(c, "conversations.history", {
      channel: im.channel.id,
      oldest: since,
      limit: 20,
    });
    if ((h.messages ?? []).some((m) => m.user === person && (!m.thread_ts || m.thread_ts === m.ts))) return true;
  }
  return false;
}
