// A ticket's story: what the change is and why, told for someone outside Radar, and kept current as the work learns.
// Two kinds of writing, kept apart (docs/plans/ticket-stories.md):
//   - the description: fixed sections (`ticket_story`), each replaced whole when the picture changes, so it never holds
//     outdated sentences; with the acceptance list as its requirements, each item ticked when it's shown to be met.
//   - notes: evidence that doesn't change the picture (findings that back the plan, review rounds, test results),
//     appended as `story_noted` events.
// Both go out to the team's tracker (the trackers module follows `story_changed`, `acceptance_met` and `story_noted`),
// so neither may name Radar's ids.

import { type Actor, type Db, event, tx } from "../data/db.ts";
import { ticketEventsOfKinds } from "../data/queries/tickets.ts";
import * as stories from "../data/tables/ticket-story.ts";
import { OutboundError, outbound } from "../forge/outbound.ts";
import { nowMs } from "../lib/time.ts";
import type { NoteKind } from "./story-notes.ts";
import { mustGet, patchTicket, type Ticket, TicketError } from "./tickets.ts";

export const SECTIONS = ["summary", "why", "context", "scope", "approach", "cause", "risk", "outcome"] as const;
export type Section = (typeof SECTIONS)[number];

/** Each section's heading, and what it holds (for help and prompts). */
export const SECTION_INFO: Record<Section, { heading: string; holds: string }> = {
  summary: { heading: "Summary", holds: "what the change is, in a paragraph a person on the team reads first" },
  why: { heading: "Why", holds: "the problem, who it affects, and the impact of leaving it" },
  context: { heading: "Context", holds: "how it connects to the rest of the software: the systems, related work, what depends on it" },
  scope: { heading: "Scope", holds: "what's in, and what's deliberately out" },
  approach: { heading: "Approach", holds: "how it's being done, and the decisions taken, with why" },
  cause: { heading: "Root cause", holds: "for a bug: the root cause, once known" },
  risk: { heading: "Risk", holds: "what could break, who would notice, and how it's guarded" },
  outcome: { heading: "Outcome", holds: "what changed and how it was verified" },
};

export type Story = Partial<Record<Section, string>>;
export type StoryNote = { by: string; at: number; text: string; kind: string };

export { NOTE_KINDS, type NoteKind, noteFromRadar } from "./story-notes.ts";

const isSection = (s: string): s is Section => (SECTIONS as readonly string[]).includes(s);

/** `s` as a section: its key (`cause`) or its heading (`Root cause`), case ignored. */
export function sectionOf(s: string): Section | null {
  const k = s.trim().toLowerCase();
  if (isSection(k)) return k;
  return SECTIONS.find((x) => SECTION_INFO[x].heading.toLowerCase() === k) ?? null;
}

const unknownSection = (s: string) =>
  new TicketError(`no story section "${s}": the sections are ${SECTIONS.map((x) => `${x} (${SECTION_INFO[x].heading})`).join(", ")}`);

/** Refuses text that names Radar's ids: the story goes out to the team's tracker. */
function checkOut(where: string, text: string): void {
  try {
    outbound({ [where]: text });
  } catch (e) {
    if (e instanceof OutboundError) throw new TicketError(e.message);
    throw e;
  }
}

/** A ticket's description, by section. */
export function storyOf(db: Db, ticket: string): Story {
  const s: Story = {};
  for (const r of stories.ofTicket(db, ticket)) if (isSection(r.section)) s[r.section] = r.body;
  return s;
}

/** Replaces sections of a ticket's description; an empty body takes one out. Records one `story_changed` naming the
 *  sections that changed. Returns them. */
export function setStory(db: Db, actor: Actor, ticket: string, sections: Story): Section[] {
  for (const [k, v] of Object.entries(sections)) {
    if (!isSection(k)) throw unknownSection(k);
    checkOut(`its ${SECTION_INFO[k].heading.toLowerCase()}`, v ?? "");
  }
  return tx(db, () => {
    const t = mustGet(db, ticket);
    const was = storyOf(db, t.id);
    const changed: Section[] = [];
    for (const [k, v] of Object.entries(sections) as [Section, string | undefined][]) {
      const body = (v ?? "").trim();
      if ((was[k] ?? "") === body) continue;
      if (body) stories.upsert(db, { ticket: t.id, section: k, body, by: actor, at: nowMs() });
      else stories.remove(db, t.id, k);
      changed.push(k);
    }
    if (changed.length) event(db, actor, "story_changed", t.id, { sections: changed });
    return changed;
  });
}

/** Markdown with `## <heading>` sections as a story: text before the first heading is the summary. Throws on a heading
 *  that isn't a section. */
export function parseStory(markdown: string): Story {
  const s: Story = {};
  let at: Section = "summary";
  let lines: string[] = [];
  const flush = () => {
    const body = lines.join("\n").trim();
    if (body) s[at] = s[at] ? `${s[at]}\n\n${body}` : body;
    lines = [];
  };
  let fence = false;
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = fence ? null : /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!h) {
      lines.push(line);
      continue;
    }
    flush();
    const k = sectionOf(h[1] as string);
    if (!k) throw unknownSection(h[1] as string);
    at = k;
  }
  flush();
  return s;
}

/** Adds a note: evidence that doesn't change the description. Refused when it names Radar's ids. */
export function noteStory(db: Db, actor: Actor, ticket: string, text: string, kind: NoteKind = "note"): void {
  const body = text.trim();
  if (!body) throw new TicketError("a note needs text");
  checkOut("the note", body);
  tx(db, () => {
    const t = mustGet(db, ticket);
    event(db, actor, "story_noted", t.id, { text: body, kind });
  });
}

/** Ticks acceptance item `n` (1-based) as met; `evidence`, when given, becomes a note. */
export function meetAcceptance(db: Db, actor: Actor, ticket: string, n: number, evidence?: string | null): Ticket {
  if (evidence?.trim()) checkOut("the evidence", evidence);
  return tx(db, () => {
    const t = mustGet(db, ticket);
    const item = t.acceptance[n - 1];
    if (!Number.isInteger(n) || !item)
      throw new TicketError(
        t.acceptance.length
          ? `${t.id}'s acceptance items are 1..${t.acceptance.length}: radar story ${t.id} shows them`
          : `${t.id} has no acceptance items: add them with radar patch ticket ${t.id} --accept "…"`,
      );
    const after = item.done
      ? t
      : patchTicket(db, actor, t.id, { acceptance: t.acceptance.map((a, i) => (i === n - 1 ? { ...a, done: true } : a)) });
    if (!item.done) event(db, actor, "acceptance_met", t.id, { n, text: item.text });
    if (evidence?.trim()) noteStory(db, actor, t.id, `Met: ${item.text}\n\n${evidence.trim()}`, "evidence");
    return after;
  });
}

/** A ticket's notes, oldest first. */
export function notesOf(db: Db, ticket: string): StoryNote[] {
  return ticketEventsOfKinds(db, ticket, ["story_noted"]).map((e) => {
    const p = JSON.parse(e.payload) as { text?: string; kind?: string };
    return { by: e.actor, at: e.at, text: String(p.text ?? ""), kind: String(p.kind ?? "note") };
  });
}

/** The description as people read it: the summary, each section written so far under its heading, and the
 *  requirements (the acceptance list) with what's met ticked. `summary` stands in when the story has none. */
export function renderStory(
  story: Story,
  acceptance: { text: string; done: boolean }[],
  o: { summary?: string | null; level?: number } = {},
): string {
  const h = "#".repeat(o.level ?? 2);
  const parts: string[] = [];
  const summary = story.summary?.trim() || o.summary?.trim();
  if (summary) parts.push(summary);
  for (const k of SECTIONS) {
    if (k === "summary") continue;
    const body = story[k]?.trim();
    if (body) parts.push(`${h} ${SECTION_INFO[k].heading}\n\n${body}`);
  }
  if (acceptance.length) parts.push(`${h} Requirements\n\n${acceptance.map((a) => `- [${a.done ? "x" : " "}] ${a.text}`).join("\n")}`);
  return parts.join("\n\n");
}

/** Whether the ticket has a story beyond a summary: what the prompts ask every ticket to have. */
export const hasStory = (s: Story): boolean => SECTIONS.some((k) => k !== "summary" && !!s[k]?.trim());
