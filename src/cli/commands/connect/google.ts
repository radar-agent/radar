// `radar connect google`: Google Drive meeting notes and the calendar (read-only), with your own OAuth client
// (src/services/google.ts).
import { spawn } from "node:child_process";
import { getMeta, setSecret } from "../../../secrets/vault.ts";
import { GOOGLE_SECRETS, GoogleError, googleService, recentMeetingNotes, signIn } from "../../../services/google.ts";
import { checkService } from "../../../services/service.ts";
import { UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { readValue } from "../../prompt.ts";

const openUrl = (url: string) => {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
};

const GOOGLE_STEPS = `To read your meeting notes, Radar needs its own Google OAuth client, made in your Google Cloud project
(one-time, about three minutes):

  1. https://console.cloud.google.com/apis/library/drive.googleapis.com and .../calendar-json.googleapis.com:
     enable the Google Drive API and the Google Calendar API.
  2. https://console.cloud.google.com/auth/branding: set up the consent screen. In a Google Workspace choose
     "Internal" (no review by Google, and the sign-in doesn't expire after a week).
  3. https://console.cloud.google.com/auth/clients: Create client, type "Desktop app", any name ("Radar").
     Copy the client ID and the client secret.
`;

export default defineCommand({
  name: "connect google",
  help: "radar connect google             Google Drive meeting notes and the calendar (read-only), with your own OAuth client",
  context: { proc: "connect", console: "off" },
  run: async (c) => {
    const v = { home: c.home, db: c.db };
    const sc = { db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: c.actor };
    if (!getMeta(c.db, GOOGLE_SECRETS.clientId) || !getMeta(c.db, GOOGLE_SECRETS.clientSecret)) {
      process.stderr.write(GOOGLE_STEPS);
      if (!process.stdin.isTTY) throw new UsageError("run this in a terminal: it asks for the client ID and secret");
      setSecret(v, c.actor, GOOGLE_SECRETS.clientId, readValue("Client ID", false));
      setSecret(v, c.actor, GOOGLE_SECRETS.clientSecret, readValue("Client secret"));
    }
    process.stderr.write("Opening Google's sign-in in your browser (read-only access to Drive and Calendar)…\n");
    try {
      const who = await signIn(v, c.actor, (url) => {
        process.stderr.write(`If it doesn't open: ${url}\n`);
        openUrl(url);
      });
      await checkService(sc, googleService);
      const notes = await recentMeetingNotes(v, { limit: 5 });
      return out(
        [
          `Connected${who.email ? ` as ${who.email}` : ""}. The sign-in is in your vault; Radar renews access as it needs it.`,
          notes.length
            ? "Your latest meeting notes in Drive:"
            : "Connected, but Drive has no files named like Gemini notes or transcripts yet.",
          ...notes.map((n) => `  ${n.modifiedTime.slice(0, 10)}  ${n.name}`),
          `Radar reads new meeting notes hourly in your working hours (weekdays ${c.cfg.serviceHours.from}:00–${c.cfg.serviceHours.to}:00; config serviceHours) while the conductor runs. The first pass reaches back a week.`,
        ].join("\n"),
      );
    } catch (e) {
      if (e instanceof GoogleError) throw new UsageError(e.message);
      throw e;
    }
  },
});
