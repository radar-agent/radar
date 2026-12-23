// The story writer (docs/plans/customer-requests.md, step 1): agents set a ticket's story one section at a time as they
// learn things; the writer reads the ticket's whole record and rewrites the story so it reads as one account of the
// work as it stands now. It runs as the `story` stage (a one-shot run, storyteller by default).
//
// A story is due when something that changes the picture happened since the writer last wrote it (a section someone
// else set, a note, a requirement met, a hand-back). It's ready at the next moment (the ticket filed, a step-back
// decided, its PR opened or closed, its work landed, the ticket done or cancelled), or after QUIET_MS with no change,
// so a run that sets several sections makes one rewrite. Marking runs in the conductor's job; writing runs in the
// `stories` tab (radar story rewrite --due), never in the conductor's loop.

import { Type } from "typebox";
import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as cursors from "../data/tables/cursors.ts";
import * as prs from "../data/tables/prs.ts";
import * as relations from "../data/tables/relations.ts";
import * as stories from "../data/tables/ticket-story.ts";
import { internalIds } from "../forge/outbound.ts";
import { type AgentCtx, runRole } from "../harness/index.ts";
import { local, nowMs } from "../lib/time.ts";
import { chooseRole } from "../tasks/stage-roles.ts";
import { notesOf, SECTION_INFO, SECTIONS, type Section, type Story, setStory, storyOf } from "../tasks/story.ts";
import { getTicket, type Ticket } from "../tasks/tickets.ts";
import { eventsAfter, lastSeq } from "./data/queries.ts";
import * as due from "./data/story-due.ts";
import { STORY_STAGE } from "./stages.ts";

export const STORYTELLER: Actor = "agent:storyteller";
const CURSOR = "stories";
/** How long a story waits after its latest change, with no moment, before it's rewritten. */
export const QUIET_MS = 30 * 60_000;
/** Tries before a story that keeps failing to rewrite is left as it is until it changes again. */
export const MAX_TRIES = 3;
/** The most a note, a hand-back or the brief adds to what the writer reads. */
const MAX_PART = 3_000;
const MAX_NOTES = 60;

/** Events that change the picture, and the moments that make a story ready at once. */
const KINDS = [
  "story_changed",
  "story_noted",
  "acceptance_met",
  "released",
  "created",
  "stepback_decided",
  "pr_created",
  "pr_closed",
  "landed",
  "status",
];

/** The moment an event is, in words, or null when it's only a change. */
function momentOf(kind: string, p: Record<string, unknown>): string | null {
  if (kind === "created") return "filed";
  if (kind === "stepback_decided") return "a step-back decided";
  if (kind === "pr_created") return "its pull request opened";
  if (kind === "pr_closed") return p.state === "MERGED" ? "its pull request merged" : "its pull request closed";
  if (kind === "landed") return "its work landed";
  if (kind === "status" && (p.to === "done" || p.to === "cancelled")) return `it's ${String(p.to)}`;
  return null;
}

/** Whether an event changes what the story should say (beyond being a moment). */
function changes(e: { kind: string; actor: string; payload: unknown }): boolean {
  const p = (e.payload ?? {}) as Record<string, unknown>;
  if (e.kind === "story_changed") return e.actor !== STORYTELLER;
  if (e.kind === "released") return Boolean(p.handedBack);
  return e.kind === "story_noted" || e.kind === "acceptance_met";
}

/** Whether a ticket gets a story written: one that has a story, an epic, or development work with a brief. Research,
 *  step-back and round tickets work on someone else's story, and have none of their own. */
export function worthStory(db: Db, t: Ticket): boolean {
  if (stories.ofTicket(db, t.id).length) return true;
  if (t.type === "epic") return Boolean(t.brief.trim());
  return Boolean(t.repo && (!t.stage || t.stage === "build") && t.brief.trim());
}

/** Reads the events since the last pass into the due list. Starts from now the first time, so history isn't replayed. */
export function markDue(db: Db): number {
  const at = cursors.get(db, CURSOR)?.seq;
  if (at === undefined) {
    cursors.set(db, CURSOR, lastSeq(db));
    return 0;
  }
  const evs = eventsAfter(db, KINDS, at);
  for (const e of evs) {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    const ticket = e.ticket ?? (e.kind === "pr_closed" && typeof p.pr === "string" ? (prs.get(db, p.pr)?.ticket ?? null) : null);
    const moment = momentOf(e.kind, p);
    if (ticket && (moment || changes(e))) {
      const was = due.get(db, ticket);
      due.put(db, {
        ticket,
        since: was ? Math.min(was.since, e.at) : e.at,
        last: Math.max(was?.last ?? 0, e.at),
        moment: moment ?? was?.moment ?? null,
        tries: was?.tries ?? 0,
        next_at: was?.next_at ?? 0,
      });
    }
    cursors.advance(db, CURSOR, e.seq);
  }
  return evs.length;
}

/** The tickets whose story is ready to write now, oldest change first. A ticket that isn't worth a story is dropped. */
export function ready(db: Db, now = nowMs()): string[] {
  const out: string[] = [];
  for (const r of due.list(db)) {
    if (r.next_at > now) continue;
    if (!r.moment && now - r.last < QUIET_MS) continue;
    const t = getTicket(db, r.ticket);
    if (!t || !worthStory(db, t)) {
      due.remove(db, r.ticket);
      continue;
    }
    out.push(r.ticket);
  }
  return out;
}

const clip = (s: string, n = MAX_PART) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Text with Radar's ids put as plain words: nothing the writer reads may hand it one to copy. */
export function plain(text: string): string {
  let out = text;
  for (const id of internalIds(text))
    out = out.replaceAll(id, id.startsWith("ask-") ? "a question" : id.startsWith("f-") ? "a review finding" : "another task");
  return out;
}

/** Everything the writer reads about a ticket, as plain text without Radar's ids. */
export function storyInput(db: Db, t: Ticket): string {
  const rows = new Map(stories.ofTicket(db, t.id).map((r) => [r.section, r]));
  const story = SECTIONS.flatMap((k) => {
    const r = rows.get(k);
    return r ? [`### ${SECTION_INFO[k].heading} (set by ${r.by.replace(/^agent:/, "")})\n\n${clip(r.body, 6_000)}`] : [];
  });
  const notes = notesOf(db, t.id).slice(-MAX_NOTES);
  const pr = prs.find(db, { ticket: t.id });
  const children = relations.list(db, { src: t.id, kind: "parent_of" }).flatMap((r) => {
    const c = getTicket(db, r.dst);
    if (!c) return [];
    const outcome = stories.ofTicket(db, c.id).find((x) => x.section === "outcome")?.body ?? "";
    return [`- ${c.title} (${c.status})${outcome ? `: ${clip(outcome, 400)}` : ""}`];
  });
  const parts = [
    `# ${t.title}`,
    `A ${t.type}, ${t.status}${t.repo ? `, in ${t.repo}` : ""}.`,
    story.length
      ? `## The story as it stands\n\n${story.join("\n\n")}`
      : "## The story as it stands\n\n(none written yet: write it from the brief and the rest of the record)",
    t.acceptance.length
      ? `## Requirements (not yours to change)\n\n${t.acceptance.map((a) => `- [${a.done ? "x" : " "}] ${a.text}`).join("\n")}`
      : "",
    t.brief.trim() ? `## The brief it was filed with\n\n${clip(t.brief)}` : "",
    notes.length
      ? `## Notes, oldest first (evidence, reviews, step-backs, the pull request)\n\n${notes.map((n) => `- ${local(n.at).slice(0, 16)} (${n.kind}): ${clip(n.text, 1_500)}`).join("\n")}`
      : "",
    t.handoff.trim() ? `## The latest hand-back\n\n${clip(t.handoff)}` : "",
    pr ? `## Its pull request\n\n${pr.url} (${pr.state.toLowerCase()})` : "",
    children.length ? `## The work under it\n\n${children.join("\n")}` : "",
  ];
  return plain(parts.filter(Boolean).join("\n\n"));
}

const Body = Type.Union([Type.String(), Type.Null()]);

/** The writer's answer: each section as it should now read. A section left out is kept; null takes it out. */
export const REWRITE = Type.Object({
  sections: Type.Object(
    Object.fromEntries(
      SECTIONS.map((k) => [k, Type.Optional({ ...Body, description: `${SECTION_INFO[k].heading}: ${SECTION_INFO[k].holds}` })]),
    ),
    { additionalProperties: false },
  ),
  changed: Type.String({ description: "one line: what this rewrite changed in the picture, or 'wording only'" }),
});

export type Rewritten = { ticket: string; sections: Section[]; changed: string; usd: number };

/** Rewrites one ticket's story now. Throws when the run fails or its answer can't be used. */
export function rewriteStory(c: AgentCtx, ticket: string): Rewritten {
  const t = getTicket(c.db, ticket);
  if (!t) throw new Error(`no ticket ${ticket}`);
  const role = chooseRole(c, { ticket: t, stage: STORY_STAGE }).role;
  const r = runRole(c, {
    role,
    stage: STORY_STAGE,
    task: "Rewrite this ticket's story as it stands now.",
    input: storyInput(c.db, t),
    timeoutMs: 10 * 60_000,
    reply: REWRITE,
  });
  if (!r.ok || !r.reply) throw new Error(r.error ?? "the writer's run failed");
  const next: Story = {};
  for (const k of SECTIONS) {
    const v = (r.reply.sections as Record<string, string | null | undefined>)[k];
    if (v === null) next[k] = "";
    else if (typeof v === "string" && v.trim()) next[k] = v;
  }
  // Every section can't go: a rewrite that leaves nothing is a failed one.
  const left = SECTIONS.filter((k) => (k in next ? next[k]?.trim() : storyOf(c.db, t.id)[k]?.trim()));
  if (!left.length) throw new Error("the writer took out every section");
  const sections = setStory(c.db, STORYTELLER, t.id, next);
  const out = { ticket: t.id, sections, changed: r.reply.changed.slice(0, 300), usd: r.usage.costUsd ?? 0 };
  event(c.db, STORYTELLER, "story_rewritten", t.id, { sections, changed: out.changed, usd: out.usd, role });
  return out;
}

/** Writes every story that's ready, one at a time. Its row comes off the list before the run, so a change made while
 *  it's written makes a row of its own. A rewrite that fails goes back on, later, up to MAX_TRIES. */
export function writeDue(c: AgentCtx, now = nowMs()): { written: Rewritten[]; failed: { ticket: string; why: string }[] } {
  markDue(c.db);
  const written: Rewritten[] = [];
  const failed: { ticket: string; why: string }[] = [];
  for (const ticket of ready(c.db, now)) {
    const was = due.get(c.db, ticket);
    if (!was) continue;
    due.remove(c.db, ticket);
    try {
      written.push(rewriteStory(c, ticket));
    } catch (e) {
      const why = (e as Error).message.slice(0, 500);
      failed.push({ ticket, why });
      const gaveUp = was.tries + 1 >= MAX_TRIES;
      if (!gaveUp)
        tx(c.db, () => {
          const since = due.get(c.db, ticket);
          due.put(c.db, {
            ...was,
            last: Math.max(was.last, since?.last ?? 0),
            moment: since?.moment ?? was.moment,
            tries: was.tries + 1,
            next_at: nowMs() + QUIET_MS * 2 ** was.tries,
          });
        });
      event(c.db, STORYTELLER, "story_rewrite_failed", ticket, { why, gaveUp });
    }
  }
  return { written, failed };
}
