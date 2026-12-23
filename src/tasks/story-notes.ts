// The notes Radar adds to a ticket's story itself (src/tasks/story.ts), from what it recorded: a review's findings and
// how each was settled, a step-back's decision, a pull request opened or merged. Apart from story.ts so the ticket and
// review code that write them don't import the story (which imports tickets).

import { type Db, event } from "../data/db.ts";
import { internalIds } from "../forge/outbound.ts";

export const NOTE_KINDS = ["note", "evidence", "review", "stepback", "pr"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

/** Adds a note of Radar's own. Lines that name Radar's ids are left out (a finding's summary or a handoff can quote
 *  one), with a line saying so; nothing is noted when nothing is left. */
export function noteFromRadar(db: Db, ticket: string, kind: NoteKind, lines: string[]): void {
  const kept = lines.filter((l) => !internalIds(l).length);
  const dropped = lines.length - kept.length;
  if (!kept.some((l) => l.trim())) return;
  if (dropped)
    kept.push(
      `(${dropped} more line${dropped === 1 ? "" : "s"} not shown: ${dropped === 1 ? "it names" : "they name"} Radar's internal records.)`,
    );
  event(db, "radar", "story_noted", ticket, { text: kept.join("\n").trim(), kind });
}
