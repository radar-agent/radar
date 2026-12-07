// Google: meeting notes in Drive and the calendar, read; Google Docs Radar writes. Through the person's own OAuth
// client (auth.ts).
import { parseWhen } from "../../lib/time.ts";
import { getMeta, setSecret } from "../../secrets/vault.ts";
import { flagOf, needFlag, type Service, ServiceError, textFrom } from "../service.ts";
import { accessToken, GOOGLE_SECRETS, signIn } from "./auth.ts";
import { createDoc } from "./docs.ts";
import { docText, driveId, recentMeetingNotes } from "./drive.ts";
import { driveMeetings } from "./meetings.ts";

const STEPS = `To read your meeting notes and write Google Docs, Radar needs its own Google OAuth client, made in your Google Cloud project
(one-time, about three minutes):

  1. https://console.cloud.google.com/apis/library/drive.googleapis.com, .../docs.googleapis.com and
     .../calendar-json.googleapis.com: enable the Google Drive, Google Docs and Google Calendar APIs.
  2. https://console.cloud.google.com/auth/branding: set up the consent screen. In a Google Workspace choose
     "Internal" (no review by Google, and the sign-in doesn't expire after a week).
  3. https://console.cloud.google.com/auth/clients: Create client, type "Desktop app", any name ("Radar").
     Copy the client ID and the client secret.
`;

export const googleService: Service = {
  id: "google",
  name: "Google",
  doc: "Meeting notes in Drive and the calendar, read; Google Docs Radar writes. Through your own OAuth client.",
  brief:
    "the person's Google Drive. Their Gemini meeting notes are read into memory on their own (the meeting pipeline). You can read any Doc they can, and write a new Doc for them: reach for one when they want a document to share or edit, not a reply in the tab. Radar can change only the Docs it created.",
  secrets: [GOOGLE_SECRETS.clientId, GOOGLE_SECRETS.clientSecret, GOOGLE_SECRETS.refresh],
  connect: "radar connect google",
  async setup(c, io) {
    const v = { home: c.home, db: c.db };
    if (!getMeta(c.db, GOOGLE_SECRETS.clientId) || !getMeta(c.db, GOOGLE_SECRETS.clientSecret)) {
      io.say(STEPS);
      if (!io.interactive) throw new ServiceError("run this in a terminal: it asks for the client ID and secret");
      setSecret(v, c.actor, GOOGLE_SECRETS.clientId, io.ask("Client ID"));
      setSecret(v, c.actor, GOOGLE_SECRETS.clientSecret, io.ask("Client secret", true));
    }
    io.say("Opening Google's sign-in in your browser (read Drive and Calendar; create Docs and change only those)…\n");
    const who = await signIn(v, c.actor, (url) => {
      io.say(`If it doesn't open: ${url}\n`);
      io.open(url);
    });
    const notes = await recentMeetingNotes(v, { limit: 5 });
    return [
      `Connected${who.email ? ` as ${who.email}` : ""}. The sign-in is in your vault; Radar renews access as it needs it.`,
      notes.length
        ? "Your latest meeting notes in Drive:"
        : "Connected, but Drive has no files named like Gemini notes or transcripts yet.",
      ...notes.map((n) => `  ${n.modifiedTime.slice(0, 10)}  ${n.name}`),
      `Radar reads new meeting notes hourly in your working hours (weekdays ${c.cfg.serviceHours.from}:00–${c.cfg.serviceHours.to}:00; config serviceHours) while the conductor runs. The first pass reaches back a week.`,
    ].join("\n");
  },
  actions: [
    {
      verb: "doc",
      access: "write",
      help: [
        'radar google doc --title "<t>" --body <file|->   write a new Google Doc (markdown) and print its link',
        "  [--template <name|id|url>] [--folder <id|url>]   copy a template, filling {{title}} and {{body}} (or adding at its end)",
      ],
      async run(c, a) {
        const doc = await createDoc(c, {
          title: needFlag(a, "title"),
          body: textFrom(a, "body"),
          template: flagOf(a, "template"),
          folder: flagOf(a, "folder"),
        });
        return doc.url;
      },
    },
    {
      verb: "read",
      access: "read",
      help: "radar google read <doc url|id>    a Google Doc as plain text",
      async run(c, a) {
        const id = driveId(a.pos[0] ?? "");
        if (!id) throw new ServiceError("radar google read <a Google Doc's URL or id>");
        return docText(c, id);
      },
    },
    {
      verb: "notes",
      access: "read",
      help: "radar google notes [--since <date>]   the latest Gemini meeting notes in Drive, with their links",
      async run(c, a) {
        const since = parseWhen(flagOf(a, "since"), "--since");
        const notes = await recentMeetingNotes(c, {
          limit: 20,
          ...(since !== null ? { since: Temporal.Instant.fromEpochMilliseconds(since).toString() } : {}),
        });
        return notes.length
          ? notes
              .map((n) => `${n.modifiedTime.slice(0, 16).replace("T", " ")}  ${n.name}${n.webViewLink ? `  ${n.webViewLink}` : ""}`)
              .join("\n")
          : "no meeting notes in Drive";
      },
    },
  ],
  async check(c) {
    const r = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: `Bearer ${await accessToken({ home: c.home, db: c.db })}` },
    });
    const j = (await r.json().catch(() => ({}))) as { email?: string };
    return r.ok ? { ok: true, account: j.email ?? null } : { ok: false, why: `Google: ${r.status}` };
  },
  sources: [driveMeetings],
};
