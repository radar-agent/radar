// Voices, drafts and edits as resources (see registry.ts).

import { deleteEdit, getEdit, listEdits, recordEdit } from "../learn/edits.ts";
import { discardDraft, finishDraft, getDraft, listDrafts, write } from "../voices/drafts.ts";
import { createVoice, deleteVoice, getVoice, listVoices, patchVoice } from "../voices/voices.ts";
import type { Ctx, Record_, Resource } from "./registry.ts";

const ts = { type: "timestamp", access: "ro", doc: "" } as const;
const agent = (c: Ctx) => ({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor: c.actor });

export const voice: Resource = {
  name: "voice",
  plural: "voices",
  doc: "A named comms profile: a person, a company, a character. Describe it, write it, learn it from a corpus, tune it with your edits.",
  id: "<name>",
  columns: ["name", "description"],
  filters: {},
  fields: {
    name: { type: "string", access: "create", required: true, doc: "a-z, 0-9, _ -" },
    description: { type: "text", access: "rw", doc: "who or what it is, in your words" },
    card: { type: "json", access: "rw", doc: '{"traits": [], "do": [], "dont": [], "lexicon": [], "notes": ""}' },
    examples: { type: "json", access: "rw", doc: "passages in the voice (a list of strings on create/patch)" },
    stats: { type: "json", access: "ro", doc: "measured habits of its examples" },
    created_by: { type: "string", access: "ro", doc: "" },
    created_at: ts,
    updated_at: ts,
  },
  list: (c) => listVoices(c.db).map((v) => ({ ...v, examples: v.examples.length })) as unknown as Record_[],
  get: (c, id) => getVoice(c.db, id) as unknown as Record_ | null,
  create: (c, i) => createVoice(c.db, c.actor, i as never) as unknown as Record_,
  patch: (c, id, i) => patchVoice(c.db, c.actor, id, i as never) as unknown as Record_,
  delete: (c, id) => deleteVoice(c.db, c.actor, id) as unknown as Record_,
};

export const draft: Resource = {
  name: "draft",
  plural: "drafts",
  doc: "Something Radar wrote for you. Edit it, then finish it: your changes are how Radar learns.",
  id: "dr-xxxxxx",
  columns: ["id", "status", "voice", "kind", "brief"],
  heavy: ["text"],
  filters: { status: "draft|final|discarded", voice: "voice name" },
  fields: {
    id: { type: "string", access: "ro", doc: "" },
    brief: { type: "text", access: "create", required: true, doc: "what to write" },
    kind: { type: "string", access: "create", doc: "message, email, doc, post… (default message)" },
    voice: { type: "ref", ref: "voice", access: "create", nullable: true, doc: "" },
    style: { type: "string", access: "create", nullable: true, doc: "for rendering later" },
    context: { type: "text", access: "create", virtual: true, doc: "facts to draw on" },
    status: {
      type: "enum",
      access: "rw",
      values: ["draft", "final", "discarded"],
      doc: "patch to final (with your text, or the edited file) or discarded",
    },
    final_text: { type: "text", access: "rw", virtual: true, doc: "your final version, when finishing" },
    path: { type: "string", access: "ro", doc: "the file to edit" },
    text: { type: "text", access: "ro", doc: "what Radar wrote" },
    created_by: { type: "string", access: "ro", doc: "" },
    created_at: ts,
    finished_at: { type: "timestamp", access: "ro", nullable: true, doc: "" },
  },
  list: (c, f) => listDrafts(c.db, { status: f.status, voice: f.voice }) as unknown as Record_[],
  get: (c, id) => getDraft(c.db, id) as unknown as Record_ | null,
  create: (c, i) => write(agent(c), i as never) as unknown as Record_,
  patch(c, id, i) {
    if (i.status === "final") {
      const r = finishDraft(agent(c), id, i.final_text as string | undefined);
      return { ...r.draft, edit: r.edit?.id ?? null, changed: r.changed } as unknown as Record_;
    }
    if (i.status === "discarded") return discardDraft(agent(c), id) as unknown as Record_;
    throw new Error("a draft is patched to status final (optionally with final_text) or discarded");
  },
  why: { delete: "drafts are kept as history; discard one instead" },
};

export const edit: Resource = {
  name: "edit",
  plural: "edits",
  doc: "Something an agent produced and what you turned it into. Paste one in to teach Radar; the sleep pass learns from them.",
  id: "ed-xxxxxx",
  columns: ["id", "domain", "scope", "context", "processed_at"],
  heavy: ["before", "after"],
  filters: { scope: "global, repo:x, voice:x…", unprocessed: "true: not yet mined by the sleep pass" },
  why: { patch: "an edit is a record of what happened; delete it and record another" },
  fields: {
    id: { type: "string", access: "ro", doc: "" },
    domain: { type: "string", access: "create", required: true, doc: "code, comms, docs" },
    scope: { type: "string", access: "create", doc: "where its lesson applies: global, repo:x, voice:x" },
    context: { type: "string", access: "create", nullable: true, doc: "a ref (ticket:…, draft:…)" },
    before: { type: "text", access: "create", required: true, doc: "what the agent produced" },
    after: { type: "text", access: "create", required: true, doc: "what you made of it" },
    created_by: { type: "string", access: "ro", doc: "" },
    created_at: ts,
    processed_at: { type: "timestamp", access: "ro", nullable: true, doc: "" },
  },
  list: (c, f) => listEdits(c.db, { scope: f.scope, unprocessed: f.unprocessed === "true" }) as unknown as Record_[],
  get: (c, id) => getEdit(c.db, id) as unknown as Record_ | null,
  create(c, i) {
    const e = recordEdit(c.db, c.actor, i as never);
    if (!e) throw new Error("before and after are the same: nothing to learn");
    return e as unknown as Record_;
  },
  delete: (c, id) => deleteEdit(c.db, c.actor, id) as unknown as Record_,
};
