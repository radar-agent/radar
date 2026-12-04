// Drafts: something Radar wrote for you, kept so your changes become learning. `radar write` makes a draft (the writer
// role, in a voice, with its rules); you edit the file (or paste your final version); `radar draft finish` records the
// difference as an edit and, if the draft had a voice, keeps your final text as one of the voice's examples. The kind
// names the channel it goes out on (email, intercom, slack…) and the audience who reads it; the writing skill's guide
// for each goes into the writer's prompt, so it doesn't rest on the agent choosing to read it.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { roleSkills } from "../context/compile.ts";
import { type Actor, event, tx } from "../data/db.ts";
import * as drafts from "../data/tables/drafts.ts";
import { type AgentCtx, runRole } from "../harness/index.ts";
import { type Edit, editRatio, recordEdit } from "../learn/edits.ts";
import type { Home } from "../lib/home.ts";
import { newId } from "../lib/ids.ts";
import { nowMs } from "../lib/time.ts";
import { MemoryError } from "../memory/notes.ts";
import { loadRole } from "../roles/roles.ts";
import { addExamples, getVoice, voiceBlock } from "./voices.ts";

export type Draft = {
  id: string;
  voice: string | null;
  style: string | null;
  kind: string;
  brief: string;
  path: string;
  text: string;
  status: "draft" | "final" | "discarded";
  created_by: string;
  created_at: number;
  finished_at: number | null;
};

type Db = AgentCtx["db"];

export function getDraft(db: Db, id: string): Draft | null {
  return drafts.get(db, id) ?? null;
}

export function listDrafts(db: Db, o: { status?: string; voice?: string } = {}): Draft[] {
  return drafts.list(
    db,
    { status: (o.status || undefined) as Draft["status"] | undefined, voice: o.voice || undefined },
    { order: [["created_at", "desc"]], limit: 200 },
  );
}

const domainOf = (kind: string) => (["doc", "report", "readme", "spec", "plan"].includes(kind) ? "docs" : "comms");

export type WriteOpts = { brief: string; kind?: string; audience?: string; voice?: string | null; style?: string | null; context?: string };

/** The writing skill's channel guides, and the kinds people call each by. */
export const CHANNELS: Record<string, string[]> = {
  email: ["email", "mail", "gmail", "outlook"],
  chat: ["chat", "slack", "teams", "discord", "dm"],
  support: ["support", "intercom", "zendesk", "helpscout", "help-scout", "front", "freshdesk", "helpdesk"],
  social: ["social", "post", "tweet", "x", "linkedin", "bluesky", "mastodon", "forum"],
  github: ["github", "gitlab", "pr", "pull-request", "issue", "comment", "review"],
  doc: ["doc", "document", "memo", "spec", "report", "plan", "proposal"],
  "release-notes": ["release-notes", "changelog", "release"],
  readme: ["readme"],
};
/** The writing skill's audience guides, and the words people use for each. */
export const AUDIENCES: Record<string, string[]> = {
  customer: ["customer", "customers", "client", "user", "users"],
  teammate: ["teammate", "team", "internal", "colleague"],
  leadership: ["leadership", "exec", "executive", "board", "investor", "investors", "stakeholder", "stakeholders"],
  buyer: ["buyer", "prospect", "sales"],
  public: ["public", "community", "open-source", "blog"],
};
const pick = (map: Record<string, string[]>, word?: string) => {
  const w = word?.trim().toLowerCase();
  return w ? (Object.entries(map).find(([, names]) => names.includes(w))?.[0] ?? null) : null;
};
/** The channel a kind goes out on ("intercom" is support), or null for one with no guide ("message"). */
export const channelOf = (kind?: string) => pick(CHANNELS, kind);
/** The audience a word names, or null. A support reply is for a customer unless told otherwise. */
export const audienceOf = (audience?: string, channel?: string | null) =>
  pick(AUDIENCES, audience) ?? (!audience && channel === "support" ? "customer" : null);

/** A guide from the writer's writing skill (the person's own copy when they have one), or "" when there's none. */
function writingGuide(home: Home, file: string): string {
  const skill = roleSkills(home, loadRole(home, "writer")).find((s) => s.name === "writing");
  const path = skill && join(skill.path, file);
  return path && existsSync(path) ? readFileSync(path, "utf8").trim() : "";
}

/** Splits the writer's notes for Radar off the draft. */
export function splitNotes(text: string): { text: string; notes: string } {
  const m = /\n+Notes for Radar:\s*\n?([\s\S]*)$/.exec(text);
  return m
    ? {
        text: text
          .slice(0, m.index)
          .replace(/\n+-{3,}\s*$/, "")
          .trim(),
        notes: (m[1] ?? "").trim(),
      }
    : { text: text.trim(), notes: "" };
}

/** Writes a draft with the writer role and saves it under documents/. Returns the draft. */
export function write(c: AgentCtx & { actor: Actor }, o: WriteOpts): Draft & { notes: string } {
  if (!o.brief?.trim()) throw new MemoryError("what should it say? give a brief");
  const kind = o.kind ?? "message";
  if (o.voice && !getVoice(c.db, o.voice)) throw new MemoryError(`no voice ${o.voice} (radar get voices)`);
  // A channel of the person's own is a file in their copy of the skill (channels/<kind>.md).
  const channel = channelOf(kind) ?? (/^[a-z0-9-]+$/.test(kind) && writingGuide(c.home, `channels/${kind}.md`) ? kind : null);
  const audience = audienceOf(o.audience, channel);
  if (o.audience && !audience) throw new MemoryError(`no audience ${o.audience}: ${Object.keys(AUDIENCES).join(", ")}`);
  const extra: Record<string, string> = {};
  const guides = [
    channel && writingGuide(c.home, `channels/${channel}.md`),
    audience && writingGuide(c.home, `audiences/${audience}.md`),
    writingGuide(c.home, "ai-tells.md"),
  ].filter(Boolean);
  if (guides.length) extra.guides = `## Your guides for this piece\n\n${guides.join("\n\n")}`;
  if (o.voice) extra.voice = voiceBlock(c.db, o.voice, o.brief);
  if (o.context) extra.context = `## Facts and context to draw on\n${o.context}`;
  const r = runRole(c, {
    role: "writer",
    task: `## Write: ${kind}${channel && channel !== kind ? ` (channel: ${channel})` : ""}${audience ? `, for ${audience === "public" ? "the public" : `a ${audience}`}` : ""}\n${o.brief}`,
    scopes: o.voice ? [`voice:${o.voice}`] : [],
    extra,
    input: "Write it now. Output only the text.",
  });
  if (!r.ok) throw new MemoryError(`the writer failed: ${r.error}`);
  const { text, notes } = splitNotes(r.text.trim().replace(/^```(?:markdown|md)?\n([\s\S]*?)\n```$/, "$1"));
  return tx(c.db, () => {
    const id = newId("dr", (x) => Boolean(getDraft(c.db, x)));
    const path = join(c.home.documents, `${id}.md`);
    writeFileSync(path, `${text}\n`);
    drafts.insert(c.db, {
      id,
      voice: o.voice ?? null,
      style: o.style ?? null,
      kind,
      brief: o.brief,
      path,
      text,
      created_by: c.actor,
      created_at: nowMs(),
    });
    event(c.db, c.actor, "draft_written", null, { draft: id, voice: o.voice, kind, channel, audience });
    return { ...(getDraft(c.db, id) as Draft), notes };
  });
}

/** Marks a draft final with your version (`text`, or the file as you left it), and records what you changed. */
export function finishDraft(
  c: AgentCtx & { actor: Actor },
  id: string,
  text?: string,
): { draft: Draft; edit: Edit | null; changed: number } {
  const d = getDraft(c.db, id);
  if (!d) throw new MemoryError(`no draft ${id}`);
  if (d.status !== "draft") throw new MemoryError(`${id} is already ${d.status}`);
  const final = (text ?? (existsSync(d.path) ? readFileSync(d.path, "utf8") : d.text)).trim();
  if (text !== undefined) writeFileSync(d.path, `${final}\n`);
  const edit = recordEdit(c.db, c.actor, {
    domain: domainOf(d.kind),
    scope: d.voice ? `voice:${d.voice}` : "global",
    context: `draft:${id}`,
    before: d.text,
    after: final,
  });
  if (d.voice && final.length <= 2000) addExamples(c.db, c.actor, d.voice, [final], `draft:${id}`);
  drafts.patch(c.db, id, { status: "final", finished_at: nowMs() });
  event(c.db, c.actor, "draft_finished", null, { draft: id, edited: Boolean(edit) });
  return { draft: getDraft(c.db, id) as Draft, edit, changed: editRatio(d.text, final) };
}

export function discardDraft(c: AgentCtx & { actor: Actor }, id: string): Draft {
  const d = getDraft(c.db, id);
  if (!d) throw new MemoryError(`no draft ${id}`);
  drafts.patch(c.db, id, { status: "discarded", finished_at: nowMs() });
  event(c.db, c.actor, "draft_discarded", null, { draft: id });
  return getDraft(c.db, id) as Draft;
}
