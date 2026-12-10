// Voices: named comms profiles. A voice is whatever you name it: you, a colleague, your company, a character. It
// doesn't matter to Radar. A voice is made of:
//   card      how it sounds: traits, do, don't, characteristic words, notes (written by you, or by the voice analyst)
//   stats     its measurable habits, computed by code from its corpus (sentence length, punctuation, person…)
//   examples  short passages in the voice; the writer imitates these more faithfully than any description
//   rules     preferences learned from your edits to its drafts (rules scoped to voice:<name>)
// Ways to build one: describe it (`radar voice describe`), write the card yourself (`radar patch voice`), learn it from
// a corpus (`radar voice learn`), and fine-tune it by pasting back what you changed (`radar voice tune`).

import { Type } from "typebox";
import { type Actor, type Db, event, tx } from "../data/db.ts";
import { patch as patchEdit } from "../data/tables/edits.ts";
import * as rules from "../data/tables/rules.ts";
import * as voiceExamples from "../data/tables/voice-examples.ts";
import * as voices from "../data/tables/voices.ts";
import { type AgentCtx, runRole } from "../harness/index.ts";
import { type Edit, lineDiff, recordEdit } from "../learn/edits.ts";
import { newId } from "../lib/ids.ts";
import { nowMs } from "../lib/time.ts";
import { MemoryError } from "../memory/notes.ts";
import { createRule, listRules } from "../memory/rules.ts";
import { index, unindex } from "../memory/search.ts";
import { describeStats, pickExamples, type Stats, stylometrics } from "./stylometrics.ts";

export type Card = { traits: string[]; do: string[]; dont: string[]; lexicon: string[]; notes: string };
export const EMPTY_CARD: Card = { traits: [], do: [], dont: [], lexicon: [], notes: "" };

export type Example = { id: string; voice: string; text: string; source: string | null; created_at: number };
export type Voice = {
  name: string;
  description: string;
  card: Card;
  stats: Stats | Record<string, never>;
  examples: Example[];
  created_by: string;
  created_at: number;
  updated_at: number;
};

export function getVoice(db: Db, name: string): Voice | null {
  const r = voices.get(db, name);
  if (!r) return null;
  return {
    ...r,
    card: { ...EMPTY_CARD, ...r.card },
    stats: r.stats as Voice["stats"],
    examples: voiceExamples.list(db, { voice: name }, { order: [["created_at", "asc"]] }),
  };
}

export function listVoices(db: Db): Voice[] {
  return voices.list(db, {}, { order: [["name", "asc"]] }).map((v) => getVoice(db, v.name) as Voice);
}

const reindex = (db: Db, v: Voice) =>
  index(db, "voice", `voice:${v.name}`, v.name, [v.description, v.card.traits.join(" "), v.card.notes].join("\n"));

function validCard(card: unknown): Card {
  const c = { ...EMPTY_CARD, ...(card as object) } as Card;
  for (const k of ["traits", "do", "dont", "lexicon"] as const)
    if (!Array.isArray(c[k]) || !c[k].every((x) => typeof x === "string")) throw new MemoryError(`card.${k} is a list of strings`);
  if (typeof c.notes !== "string") throw new MemoryError("card.notes is text");
  return c;
}

export function createVoice(db: Db, actor: Actor, v: { name: string; description?: string; card?: unknown; examples?: string[] }): Voice {
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(v.name)) throw new MemoryError(`voice name ${v.name}: a-z, 0-9, _ -`);
  if (getVoice(db, v.name)) throw new MemoryError(`a voice named ${v.name} already exists`);
  const card = validCard(v.card ?? {});
  return tx(db, () => {
    const now = nowMs();
    voices.insert(db, {
      name: v.name,
      description: v.description ?? "",
      card,
      stats: {},
      created_by: actor,
      created_at: now,
      updated_at: now,
    });
    for (const text of v.examples ?? []) insertExample(db, v.name, text, "created");
    if (v.examples?.length) updateStats(db, v.name);
    event(db, actor, "voice_created", null, { voice: v.name });
    const voice = getVoice(db, v.name) as Voice;
    reindex(db, voice);
    return voice;
  });
}

function insertExample(db: Db, voice: string, text: string, source: string | null): void {
  const t = text.trim();
  if (!t) return;
  if (voiceExamples.exists(db, { voice, text: t })) return;
  const id = newId("vx", (x) => voiceExamples.exists(db, { id: x }));
  voiceExamples.insert(db, { id, voice, text: t, source, created_at: nowMs() });
}

function updateStats(db: Db, voice: string): void {
  const texts = voiceExamples.list(db, { voice }).map((r) => r.text);
  voices.patch(db, voice, { stats: texts.length ? stylometrics(texts.join("\n\n")) : {}, updated_at: nowMs() });
}

export function patchVoice(db: Db, actor: Actor, name: string, p: { description?: string; card?: unknown; examples?: string[] }): Voice {
  const old = getVoice(db, name);
  if (!old) throw new MemoryError(`no voice ${name}`);
  for (const k of Object.keys(p))
    if (!["description", "card", "examples"].includes(k)) throw new MemoryError(`can't change voice field ${k}`);
  return tx(db, () => {
    const card = p.card !== undefined ? validCard({ ...old.card, ...(p.card as object) }) : old.card;
    voices.patch(db, name, { description: p.description ?? old.description, card, updated_at: nowMs() });
    if (p.examples) {
      voiceExamples.removeWhere(db, { voice: name });
      for (const t of p.examples) insertExample(db, name, t, "edited");
      updateStats(db, name);
    }
    event(db, actor, "voice_updated", null, { voice: name, fields: Object.keys(p) });
    const v = getVoice(db, name) as Voice;
    reindex(db, v);
    return v;
  });
}

/** Deletes the voice and its examples. Rules learned for it are retired, not deleted (their history stays). */
export function deleteVoice(db: Db, actor: Actor, name: string): Voice {
  const v = getVoice(db, name);
  if (!v) throw new MemoryError(`no voice ${name}`);
  tx(db, () => {
    voiceExamples.removeWhere(db, { voice: name });
    voices.remove(db, name);
    rules.retireScope(db, `voice:${name}`, nowMs());
    unindex(db, "voice", `voice:${name}`);
    event(db, actor, "voice_deleted", null, { voice: name });
  });
  return v;
}

/** Adds passages to a voice's examples (deduplicated) and recomputes its stats. */
export function addExamples(db: Db, actor: Actor, name: string, texts: string[], source: string | null = null): Voice {
  if (!getVoice(db, name)) throw new MemoryError(`no voice ${name}`);
  tx(db, () => {
    for (const t of texts) insertExample(db, name, t, source);
    updateStats(db, name);
    event(db, actor, "voice_examples_added", null, { voice: name, count: texts.length });
  });
  return getVoice(db, name) as Voice;
}

const O = Type.Optional;
/** What the voice analyst hands back (src/harness/reply.ts): a card, any part of it. */
const CARD = Type.Object({
  traits: O(Type.Array(Type.String())),
  do: O(Type.Array(Type.String())),
  dont: O(Type.Array(Type.String())),
  lexicon: O(Type.Array(Type.String({ description: "A characteristic word or phrase." }))),
  notes: O(Type.String({ description: "One paragraph." })),
});

/** Learns a voice from a corpus: stats by code, the most typical passages as examples by code, then the voice analyst
 * (a small model) writes the card from those examples and stats. Creates the voice if it doesn't exist. */
export function learnVoice(
  c: AgentCtx & { actor: Actor },
  name: string,
  texts: string[],
  o: { examples?: number; card?: boolean } = {},
): Voice {
  if (!texts.join("").trim()) throw new MemoryError("the corpus is empty");
  if (!getVoice(c.db, name)) createVoice(c.db, c.actor, { name, description: "learned from a corpus" });
  const examples = pickExamples(texts, o.examples ?? 6);
  addExamples(c.db, c.actor, name, examples.length ? examples : texts.map((t) => t.slice(0, 1200)), "corpus");
  const stats = stylometrics(texts.join("\n\n"));
  voices.patch(c.db, name, { stats });
  if (o.card === false) return getVoice(c.db, name) as Voice;
  const r = runRole(c, {
    role: "voice-analyst",
    task: `Describe the voice "${name}".`,
    input: `Measured habits of the full corpus: ${describeStats(stats)}.\n\nSamples:\n\n${examples.map((e, i) => `--- sample ${i + 1}\n${e}`).join("\n\n")}`,
    reply: CARD,
  });
  if (!r.ok || !r.reply) throw new MemoryError(`the voice analyst failed: ${r.error}`);
  return patchVoice(c.db, c.actor, name, { card: r.reply });
}

/** Builds (or rebuilds) a voice's card from a description in your words. */
export function describeVoice(c: AgentCtx & { actor: Actor }, name: string, description: string): Voice {
  if (!getVoice(c.db, name)) createVoice(c.db, c.actor, { name, description });
  const r = runRole(c, {
    role: "voice-analyst",
    task: `Describe the voice "${name}".`,
    input: `Description, in the owner's words:\n${description}`,
    reply: CARD,
  });
  if (!r.ok || !r.reply) throw new MemoryError(`the voice analyst failed: ${r.error}`);
  return patchVoice(c.db, c.actor, name, { description, card: r.reply });
}

/** What the consolidator hands back (src/harness/reply.ts): a preference per thing the edits show. */
const PREFERENCES = Type.Object({
  preferences: Type.Array(
    Type.Object({
      edit: O(Type.String({ description: "The edit's id." })),
      statement: Type.String({ description: "The preference, as a short instruction that would have produced the person's version." }),
      matches_rule: O(Type.Union([Type.String({ description: "The id of an existing rule that already says it." }), Type.Null()])),
      domain: O(Type.Union([Type.Literal("code"), Type.Literal("comms"), Type.Literal("docs")])),
    }),
  ),
});

/** Fine-tunes a voice from an edit you made: the edit is recorded, your version becomes an example, and the
 * consolidator infers what the edit says about the voice. Each preference becomes a rule for this voice: `proposed`
 * (you made the edit on purpose, so it skips candidate) or `accepted` with `accept`. */
export function tuneVoice(
  c: AgentCtx & { actor: Actor },
  name: string,
  before: string,
  after: string,
  o: { accept?: boolean; infer?: boolean } = {},
) {
  if (!getVoice(c.db, name)) throw new MemoryError(`no voice ${name}`);
  const edit = recordEdit(c.db, c.actor, { domain: "comms", scope: `voice:${name}`, context: `voice:${name}`, before, after });
  if (!edit) return { edit: null, rules: [] as string[] };
  if (after.length <= 2000) addExamples(c.db, c.actor, name, [after], `edit:${edit.id}`);
  if (o.infer === false) return { edit, rules: [] as string[] };
  const rules = inferPreferences(c, [edit], o.accept ? "accepted" : "proposed");
  return { edit, rules };
}

/** Asks the consolidator what the edits say, and turns each preference into a rule (or evidence on a matching one).
 * Returns the rule ids touched. Marks the edits processed. */
export function inferPreferences(
  c: AgentCtx & { actor: Actor },
  edits: Edit[],
  status: "candidate" | "proposed" | "accepted" = "candidate",
): string[] {
  if (!edits.length) return [];
  const scopes = [...new Set(edits.map((e) => e.scope))];
  const existing = listRules(c.db, { status: ["candidate", "proposed", "accepted"] }).filter((r) => scopes.includes(r.scope));
  const input = [
    existing.length ? `Existing rules in these scopes:\n${existing.map((r) => `- ${r.id} (${r.scope}): ${r.statement}`).join("\n")}` : "",
    ...edits.map((e) => `--- edit ${e.id} (${e.domain}, ${e.scope})\n${lineDiff(e.before, e.after)}`),
  ]
    .filter(Boolean)
    .join("\n\n");
  const r = runRole(c, { role: "consolidator", task: "Infer preferences from these edits.", input, reply: PREFERENCES });
  if (!r.ok || !r.reply) throw new MemoryError(`the consolidator failed: ${r.error}`);
  const reply = r.reply;
  const touched: string[] = [];
  for (const p of reply.preferences ?? []) {
    const e = edits.find((x) => x.id === p.edit) ?? edits[0];
    if (!e || !p.statement?.trim()) continue;
    const ref = `edit:${e.id}`;
    const match = p.matches_rule ? existing.find((x) => x.id === p.matches_rule) : undefined;
    if (match) {
      const ev = [...new Set([...match.evidence, ref])];
      rules.patch(c.db, match.id, { evidence: ev, updated_at: nowMs() });
      event(c.db, c.actor, "rule_evidence", null, { rule: match.id, edit: e.id });
      touched.push(match.id);
      continue;
    }
    const human = c.actor.startsWith("human:");
    const rule = createRule(c.db, c.actor, {
      statement: p.statement.trim(),
      domain: p.domain && /^[a-z]+$/.test(p.domain) ? p.domain : e.domain,
      scope: e.scope,
      source: "repeated_edit",
      evidence: [ref],
      status: status === "accepted" && !human ? "proposed" : status,
    });
    touched.push(rule.id);
  }
  const now = nowMs();
  for (const e of edits) patchEdit(c.db, e.id, { processed_at: now });
  return touched;
}

/** The writer's view of a voice: card, measured habits and the examples closest to the brief. */
export function voiceBlock(db: Db, name: string, brief: string, maxExamples = 3): string {
  const v = getVoice(db, name);
  if (!v) throw new MemoryError(`no voice ${name}`);
  const words = new Set(brief.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  const score = (t: string) => (t.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => words.has(w)).length;
  const examples = [...v.examples].sort((a, b) => score(b.text) - score(a.text) || b.created_at - a.created_at).slice(0, maxExamples);
  const list = (label: string, xs: string[]) => (xs.length ? `${label}:\n${xs.map((x) => `- ${x}`).join("\n")}` : "");
  return [
    `## Voice: ${v.name}`,
    v.description,
    list("Traits", v.card.traits),
    list("Do", v.card.do),
    list("Don't", v.card.dont),
    v.card.lexicon.length ? `Characteristic words: ${v.card.lexicon.join(", ")}` : "",
    v.card.notes,
    "words" in v.stats && v.stats.words ? `Measured habits: ${describeStats(v.stats as Stats)}.` : "",
    examples.length
      ? `Examples in this voice (match how they sound, not what they say):\n\n${examples.map((e) => `"""\n${e.text}\n"""`).join("\n\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Whether an exported chat message is something a person typed (not a harness summary, tool output or pasted log):
 *  only those teach a voice. */
export function humanMessage(m: string): boolean {
  const t = m.trim();
  if (!t || t.length > 1200) return false;
  if (
    /^</.test(t) ||
    /session is being continued|^(summary|analysis):|primary request and intent|pending tasks|current work:|\[request interrupted/i.test(t)
  )
    return false;
  if (/^(caveat|command-name|local-command)/i.test(t)) return false;
  return true;
}
