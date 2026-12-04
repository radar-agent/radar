// The clock: Radar's built-in source of "it's time". Each conductor tick it turns dates Radar already keeps into
// events, once each: a commitment coming due within a day, a commitment overdue, a note whose review date has come.
// The lead hears them like any other news (src/lead/wake.ts), so a deadline wakes it before it passes instead of after.
import { type Db, event } from "../data/db.ts";
import { commitmentsDue, notesToReview, timeDueAnnounced } from "../data/queries/conductor.ts";
import { nowMs } from "../lib/time.ts";

const DAY_MS = 86_400_000;

export type Due = { ref: string; phase: "due_soon" | "overdue" | "review"; at: number; text: string };

/** What has come due and hasn't been announced yet. */
export function dueNow(db: Db, now = nowMs()): Due[] {
  const out: Due[] = [];
  const commitments = commitmentsDue(db, now + DAY_MS);
  for (const c of commitments) {
    // A due date is a day: it's overdue once that whole day has passed.
    const phase = now >= c.due_at + DAY_MS ? "overdue" : "due_soon";
    out.push({ ref: `commitment:${c.id}`, phase, at: c.due_at, text: `${c.mine ? "you" : c.owner}: ${c.text}` });
  }
  const notes = notesToReview(db, now);
  for (const n of notes) out.push({ ref: `note:${n.id}`, phase: "review", at: n.review_by, text: n.title });
  return out.filter((d) => !timeDueAnnounced(db, d.ref, d.phase, d.at));
}

/** Announces what's come due. Cheap (two indexed queries); run every tick. */
export function clockTick(db: Db, now = nowMs()): Due[] {
  const due = dueNow(db, now);
  for (const d of due) event(db, "clock", "time_due", null, d);
  return due;
}
