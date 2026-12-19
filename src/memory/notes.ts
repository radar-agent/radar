// Notes and beliefs. A note is about something (a thread, a person, a topic, a project); its beliefs are what Radar
// thinks about it, each with how it knows (basis), what shows it (evidence), what it depends on (rests_on), and when it
// held. Beliefs are bitemporal and never edited in place: when one stops being true it gets a valid_until; when a
// better one replaces it, the new one supersedes it. A belief that rests on one that no longer holds is stale. That's
// derived, never stored, so it can't drift.

import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as beliefs from "../data/tables/beliefs.ts";
import * as notes from "../data/tables/notes.ts";
import { slugify, toMs } from "../lib/ids.ts";
import { nowMs } from "../lib/time.ts";
import { index, unindex } from "./search.ts";

export const BASES = ["observed", "reported", "inferred", "confirmed"] as const;
export type Basis = (typeof BASES)[number];
export const NOTE_STATUSES = ["active", "dormant", "closed"] as const;

export class MemoryError extends Error {
  override name = "MemoryError";
}

export type Note = {
  id: string;
  kind: string;
  title: string;
  status: string;
  body: string;
  links: string[];
  review_by: number | null;
  created_by: string;
  created_at: number;
  updated_at: number;
};
export type Belief = {
  id: string;
  note: string;
  claim: string;
  basis: Basis;
  evidence: string[];
  rests_on: string[];
  valid_from: number;
  valid_until: number | null;
  recorded_at: number;
  superseded_by: string | null;
  created_by: string;
};

/** A reference to anything: `<kind>:<id>[#anchor]`, e.g. ticket:rd-4f2a9k, note:pricing#b3, commit:abc123, url:https://… */
export const isRef = (s: string) => /^[a-z][a-z0-9_-]*:.+/.test(s);

/** Why `refs` (a belief's or a rule's evidence, `what`) aren't all refs, naming each that isn't and what one looks like;
 *  null when they are. A list flag splits on commas, so prose given as evidence arrives in pieces. */
export function refsProblem(refs: string[], what: string): string | null {
  const bad = refs.filter((r) => !isRef(r));
  if (!bad.length) return null;
  return `${what} is refs (kind:id), and ${bad.map((b) => `"${b}"`).join(", ")} ${bad.length === 1 ? "isn't one" : "aren't"}. Name where it's shown: conversation:<date> for what the person told you (conversation:2026-12-18), url:<link>, ticket:<id>, source:<id>, or any <kind>:<id>, comma-separated. Put the words themselves in the claim.`;
}

const reindexNote = (db: Db, n: Note) => index(db, "note", `note:${n.id}`, n.title, `${n.kind}\n${n.body}`);
const reindexBelief = (db: Db, b: Belief) => index(db, "belief", `belief:${b.id}`, b.claim, `${b.basis} ${b.evidence.join(" ")}`);

export function getNote(db: Db, id: string): Note | null {
  return notes.get(db, id) ?? null;
}

export function listNotes(db: Db, o: { kind?: string; status?: string } = {}): Note[] {
  return notes.list(db, { kind: o.kind || undefined, status: o.status || undefined }, { order: [["updated_at", "desc"]] });
}

export type NewNote = { id?: string; kind: string; title: string; status?: string; body?: string; links?: string[]; review_by?: unknown };

export function createNote(db: Db, actor: Actor, n: NewNote): Note {
  if (!n.title?.trim()) throw new MemoryError("a note needs a title");
  if (!/^[a-z][a-z0-9_-]*$/.test(n.kind)) throw new MemoryError(`kind ${n.kind}: lower-case word`);
  const id = n.id ?? slugify(n.title);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new MemoryError(`note id ${id}: a-z, 0-9 and -`);
  if (getNote(db, id)) throw new MemoryError(`a note ${id} already exists`);
  if (n.status && !NOTE_STATUSES.includes(n.status as never)) throw new MemoryError(`status is ${NOTE_STATUSES.join(", ")}`);
  for (const l of n.links ?? []) if (!isRef(l)) throw new MemoryError(`link ${l} isn't a ref (kind:id)`);
  return tx(db, () => {
    const now = nowMs();
    notes.insert(db, {
      id,
      kind: n.kind,
      title: n.title.trim(),
      status: n.status ?? "active",
      body: n.body ?? "",
      links: n.links ?? [],
      review_by: toMs(n.review_by, "review_by"),
      created_by: actor,
      created_at: now,
      updated_at: now,
    });
    const note = getNote(db, id) as Note;
    reindexNote(db, note);
    event(db, actor, "note_created", null, { note: id, kind: n.kind });
    return note;
  });
}

const NOTE_PATCH = ["kind", "title", "status", "body", "links", "review_by"] as const;

export function patchNote(db: Db, actor: Actor, id: string, p: Partial<NewNote>): Note {
  return tx(db, () => {
    const old = getNote(db, id);
    if (!old) throw new MemoryError(`no note ${id}`);
    for (const k of Object.keys(p)) if (!NOTE_PATCH.includes(k as never)) throw new MemoryError(`can't change note field ${k}`);
    if (p.status && !NOTE_STATUSES.includes(p.status as never)) throw new MemoryError(`status is ${NOTE_STATUSES.join(", ")}`);
    const next = { ...old, ...p, ...(p.review_by !== undefined ? { review_by: toMs(p.review_by, "review_by") } : {}) } as Note;
    const changes: Record<string, [unknown, unknown]> = {};
    for (const k of NOTE_PATCH) if (JSON.stringify(old[k]) !== JSON.stringify(next[k])) changes[k] = [old[k], next[k]];
    if (!Object.keys(changes).length) return old;
    notes.patch(db, id, {
      kind: next.kind,
      title: next.title,
      status: next.status,
      body: next.body,
      links: next.links,
      review_by: next.review_by,
      updated_at: nowMs(),
    });
    const note = getNote(db, id) as Note;
    reindexNote(db, note);
    event(db, actor, "note_updated", null, {
      note: id,
      changes: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, k === "body" ? ["…", "…"] : v])),
    });
    return note;
  });
}

/** Deletes a note and its beliefs, unless a belief elsewhere rests on one of them. */
export function deleteNote(db: Db, actor: Actor, id: string): Note {
  return tx(db, () => {
    const n = getNote(db, id);
    if (!n) throw new MemoryError(`no note ${id}`);
    const mine = beliefsOf(db, id).map((b) => b.id);
    const dependents = beliefs
      .listOutsideNote(db, id)
      .filter((b) => b.rests_on.some((r) => mine.some((m) => r === `belief:${m}` || r.endsWith(m))));
    if (dependents.length)
      throw new MemoryError(`beliefs elsewhere rest on this note's beliefs: ${dependents.map((d) => d.id).join(", ")}`);
    for (const b of mine) unindex(db, "belief", `belief:${b}`);
    beliefs.removeWhere(db, { note: id });
    notes.remove(db, id);
    unindex(db, "note", `note:${id}`);
    event(db, actor, "note_deleted", null, { note: n });
    return n;
  });
}

export function getBelief(db: Db, id: string): Belief | null {
  return beliefs.get(db, id) ?? null;
}

export function beliefsOf(db: Db, note: string, o: { current?: boolean } = {}): Belief[] {
  return beliefs.list(db, { note, valid_until: o.current ? null : undefined }, { order: [["recorded_at", "asc"]] });
}

export function listBeliefs(db: Db, o: { note?: string; current?: boolean; basis?: string } = {}): Belief[] {
  return beliefs.list(
    db,
    { note: o.note || undefined, valid_until: o.current ? null : undefined, basis: (o.basis || undefined) as Basis | undefined },
    { order: [["recorded_at", "desc"]], limit: 1000 },
  );
}

export type NewBelief = {
  note: string;
  claim: string;
  basis: Basis;
  evidence: string[];
  rests_on?: string[];
  valid_from?: unknown;
  valid_until?: unknown;
  supersedes?: string;
  id?: string;
};

/** Belief ids look like `<note>#b<n>`; a ref to one is `belief:<note>#b<n>` (`note:<note>#b<n>` is read too). */
const beliefIdOfRef = (ref: string) => ref.replace(/^(belief|note|thread|person|topic|project|customer):/, "");

export function addBelief(db: Db, actor: Actor, b: NewBelief): Belief {
  if (!getNote(db, b.note)) throw new MemoryError(`no note ${b.note}`);
  if (!b.claim?.trim()) throw new MemoryError("a belief needs a claim");
  if (!BASES.includes(b.basis)) throw new MemoryError(`basis is one of ${BASES.join(", ")}`);
  if (!Array.isArray(b.evidence) || !b.evidence.length)
    throw new MemoryError(
      "a belief needs at least one piece of evidence: --evidence <kind>:<id>, such as conversation:<date> for what the person told you, url:<link> or ticket:<id>",
    );
  const bad = refsProblem(b.evidence, "evidence") ?? refsProblem(b.rests_on ?? [], "rests_on");
  if (bad) throw new MemoryError(bad);
  return tx(db, () => {
    const n = beliefs.count(db, { note: b.note });
    let id = b.id ?? `${b.note}#b${n + 1}`;
    while (getBelief(db, id)) id = `${b.note}#b${Number(id.split("#b")[1]) + 1}`;
    const now = nowMs();
    const from = toMs(b.valid_from, "valid_from") ?? now;
    beliefs.insert(db, {
      id,
      note: b.note,
      claim: b.claim.trim(),
      basis: b.basis,
      evidence: b.evidence,
      rests_on: b.rests_on ?? [],
      valid_from: from,
      valid_until: toMs(b.valid_until, "valid_until"),
      recorded_at: now,
      created_by: actor,
    });
    if (b.supersedes) {
      const old = getBelief(db, beliefIdOfRef(b.supersedes));
      if (!old) throw new MemoryError(`no belief ${b.supersedes} to supersede`);
      beliefs.supersede(db, old.id, id, from);
    }
    notes.patch(db, b.note, { updated_at: now });
    const belief = getBelief(db, id) as Belief;
    reindexBelief(db, belief);
    event(db, actor, "belief_added", null, { belief: id, basis: b.basis, supersedes: b.supersedes });
    return belief;
  });
}

/** Ends a belief's validity (it stopped being true, or was wrong). The record stays: history is the point. */
export function invalidateBelief(db: Db, actor: Actor, id: string, at: unknown = nowMs(), why = ""): Belief {
  return tx(db, () => {
    const b = getBelief(db, id);
    if (!b) throw new MemoryError(`no belief ${id}`);
    beliefs.patch(db, id, { valid_until: toMs(at, "valid_until") });
    event(db, actor, "belief_invalidated", null, { belief: id, why });
    return getBelief(db, id) as Belief;
  });
}

/** Deletes a belief recorded by mistake. Refused when another belief rests on it or supersedes it: invalidate it instead. */
export function deleteBelief(db: Db, actor: Actor, id: string): Belief {
  return tx(db, () => {
    const b = getBelief(db, id);
    if (!b) throw new MemoryError(`no belief ${id}`);
    const deps = beliefs.list(db).filter((x) => x.rests_on.some((r) => beliefIdOfRef(r) === id));
    if (deps.length) throw new MemoryError(`${deps.map((d) => d.id).join(", ")} rest on ${id}; invalidate it instead`);
    beliefs.patchWhere(db, { superseded_by: id }, { superseded_by: null });
    beliefs.remove(db, id);
    unindex(db, "belief", `belief:${id}`);
    event(db, actor, "belief_deleted", null, { belief: b });
    return b;
  });
}

/** Current beliefs that rest on a belief that no longer holds (directly or through a chain): truth maintenance. */
export function staleBeliefs(db: Db): { belief: Belief; because: string[] }[] {
  const all = beliefs.list(db);
  const byId = new Map(all.map((b) => [b.id, b]));
  const memo = new Map<string, string[]>();
  const why = (b: Belief, seen: Set<string>): string[] => {
    if (memo.has(b.id)) return memo.get(b.id) as string[];
    const out: string[] = [];
    for (const ref of b.rests_on) {
      const dep = byId.get(beliefIdOfRef(ref));
      if (!dep || seen.has(dep.id)) continue;
      if (dep.valid_until !== null) out.push(dep.id);
      else {
        seen.add(dep.id);
        if (why(dep, seen).length) out.push(dep.id);
      }
    }
    memo.set(b.id, out);
    return out;
  };
  return all
    .filter((b) => b.valid_until === null)
    .map((b) => ({ belief: b, because: why(b, new Set([b.id])) }))
    .filter((x) => x.because.length);
}

/** What a belief rests on, all the way down (for `radar trace`). */
export function trace(db: Db, id: string, depth = 0, seen = new Set<string>()): string[] {
  const b = getBelief(db, id);
  if (!b || seen.has(id)) return [];
  seen.add(id);
  const pad = "  ".repeat(depth);
  const state = b.valid_until !== null ? ` (no longer holds${b.superseded_by ? `; superseded by ${b.superseded_by}` : ""})` : "";
  const lines = [`${pad}${b.id} [${b.basis}] ${b.claim}${state}`, `${pad}  evidence: ${b.evidence.join(", ")}`];
  for (const r of b.rests_on) lines.push(...trace(db, beliefIdOfRef(r), depth + 1, seen));
  return lines;
}
