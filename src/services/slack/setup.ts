// `radar connect slack`: the person makes Radar's app in their workspace from Radar's manifest (Slack fills the form
// in from a link), installs it, and pastes its bot token. Radar then learns who it is there and who the person is.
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
  return [
    `Connected to ${me.team} as @${me.user}.${you.user ? "" : " Radar couldn't find you by that email, so your messages count as anyone's until you run radar connect slack again."}`,
    "DM it, or mention it in a channel it's in; it reads Slack every minute in your working hours while the conductor runs.",
    "To have it read a channel for requests and promises: radar slack watch #channel (or tell Radar which).",
    "It posts where others read only with your OK, in your inbox.",
  ].join("\n");
}
