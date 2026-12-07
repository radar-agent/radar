// Gemini meeting notes in Drive, polled into the meeting pipeline.
import { sourceOfDriveFile } from "../../data/queries/services.ts";
import type { Source } from "../service.ts";
import { docText, recentMeetingNotes } from "./drive.ts";

const SETTLE_MS = 15 * 60_000; // Gemini keeps writing a meeting's notes for a while after it ends
const BACKFILL_DAYS = 7; // the first poll reaches back this far

/** "The Daily Developer - 2026/11/27 09:26 PDT - Notes by Gemini" → "The Daily Developer". */
export const meetingTitle = (name: string) =>
  name
    .replace(/\s+-\s+Notes by Gemini\s*$/i, "")
    .replace(/\s+-\s+\d{4}\/\d{2}\/\d{2}\s+\d{1,2}:\d{2}(\s+[A-Z]{2,4})?\s*$/, "")
    .trim() || name;

export const driveMeetings: Source = {
  id: "drive-meetings",
  doc: "Gemini meeting notes in Google Drive, into the meeting pipeline (commitments, decisions, what was learned)",
  everyMs: 60 * 60_000, // hourly, in working hours only (config serviceHours)
  async poll(c, cursor, now) {
    const v = { home: c.home, db: c.db };
    const since = cursor ?? Temporal.Instant.fromEpochMilliseconds(now - BACKFILL_DAYS * 86_400_000).toString();
    const files = (await recentMeetingNotes(v, { since, limit: 50 })).filter((f) => f.mimeType === "application/vnd.google-apps.document");
    const settled = files
      .filter((f) => now - Temporal.Instant.from(f.modifiedTime).epochMilliseconds > SETTLE_MS)
      .sort((a, b) => a.modifiedTime.localeCompare(b.modifiedTime));
    let found = 0;
    let next = cursor;
    for (const f of settled) {
      const seen = sourceOfDriveFile(c.db, f.id);
      if (!seen) {
        const text = await docText(v, f.id);
        const r = c.pipes.meeting({
          text,
          name: `${f.name}.txt`,
          title: meetingTitle(f.name),
          meta: { drive: f.id, url: f.webViewLink ?? null, from: "google-drive" },
        });
        if (!r.duplicate) found++;
      }
      next = f.modifiedTime;
    }
    return {
      cursor: next,
      found,
      note: settled.length < files.length ? `${files.length - settled.length} still being written` : undefined,
    };
  },
};
