// Google: the person's Drive, Docs, Sheets, Slides and Calendar, through their own OAuth client (auth.ts). Meeting
// notes are read into memory on their own (meetings.ts); everything else is a command, one file per product.
import { parseWhen } from "../../lib/time.ts";
import { getMeta, setSecret } from "../../secrets/vault.ts";
import { flagOf, type Service, ServiceError } from "../service.ts";
import { gapi } from "./api.ts";
import { accessToken, GOOGLE_SECRETS, signIn } from "./auth.ts";
import { calendarActions } from "./calendar.ts";
import { docsActions } from "./docs.ts";
import { docText, driveActions, GDOC, GSHEET, GSLIDES, kindOf, recentMeetingNotes, resolveFile } from "./drive.ts";
import { driveMeetings } from "./meetings.ts";
import { sheetsActions, sheetText } from "./sheets.ts";
import { slidesActions, slidesText } from "./slides.ts";
import { structureActions } from "./structure.ts";

const STEPS = `To work in your Drive, Docs, Sheets, Slides and Calendar, Radar needs its own Google OAuth client, made in your Google
Cloud project (one-time, about three minutes):

  1. https://console.cloud.google.com/apis/library: enable the Google Drive, Google Docs, Google Sheets, Google Slides
     and Google Calendar APIs.
  2. https://console.cloud.google.com/auth/branding: set up the consent screen. In a Google Workspace choose
     "Internal" (no review by Google, and the sign-in doesn't expire after a week).
  3. https://console.cloud.google.com/auth/clients: Create client, type "Desktop app", any name ("Radar").
     Copy the client ID and the client secret.
`;

export const googleService: Service = {
  id: "google",
  name: "Google",
  doc: "Drive, Docs, Sheets, Slides and Calendar: find, read, write and organise your files and events. Through your own OAuth client.",
  brief:
    "the person's Google Drive, Docs, Sheets, Slides and Calendar, with their access. Find files by words (`search`), by recency or as templates, and read any of them as text (`read`: a Doc, a Sheet's tabs as CSV, a deck slide by slide). Write a new Doc, Sheet or deck (from a template when there is one: `templates` lists them), edit existing ones, and organise Drive. For layout and styling plain text can't do (a letterhead's tables, spacing, fonts, headers), read the structure with `outline` (or `json`), send the API's own requests with `batch`, and check the result by `export --as pdf` and looking at it. Reach for a document when the person wants something to share or edit, not a long reply in the tab. Their Gemini meeting notes are read into memory on their own. Sharing a file and inviting guests email other people, so they wait for the person's OK; edits are recorded. Trash only what the person asked you to.",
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
    io.say("Opening Google's sign-in in your browser (Drive, Docs, Sheets and Slides, and your calendar's events)…\n");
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
      verb: "read",
      access: "read",
      help: "radar google read <file>           any file as text: a Doc, a Sheet's tabs as CSV, a deck slide by slide, a text file (<file>: a URL, an id or a name)",
      async run(c, a) {
        const f = await resolveFile(c, a.pos.join(" "));
        if (f.mimeType === GDOC) return docText(c, f.id);
        if (f.mimeType === GSHEET) return sheetText(c, f.id);
        if (f.mimeType === GSLIDES) return slidesText(c, f.id);
        if (f.mimeType.startsWith("text/") || f.mimeType === "application/json")
          return gapi<string>(c, `Drive download of ${f.name}`, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}`, {
            query: { alt: "media", supportsAllDrives: true },
            text: true,
          });
        throw new ServiceError(
          `${f.name} is a ${kindOf(f.mimeType)} (${f.mimeType}), not text: radar google export it, or radar google copy it to make a Google file`,
        );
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
    ...driveActions,
    ...docsActions,
    ...sheetsActions,
    ...slidesActions,
    ...structureActions,
    ...calendarActions,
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
