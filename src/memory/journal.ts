// The journal: what was decided and why. Decisions, rulings and experiments, each with its context, the options, the
// choice, the reasoning, and a check that shows it still holds. A ruling can carry the rule it creates, accepted at
// once because you made it.

import { type Actor, type Db, event, tx } from "../data/db.ts";
import * as journal from "../data/tables/journal.ts";
import * as rules from "../data/tables/rules.ts";
import { newId, toMs } from "../lib/ids.ts";
import { nowMs } from "../lib/time.ts";
import { MemoryError } from "./notes.ts";
import { createRule, type NewRule } from "./rules.ts";
import { index, unindex } from "./search.ts";

export const ENTRY_TYPES = ["decision", "ruling", "experiment"] as const;
export const ENTRY_STATUSES = ["proposed", "accepted", "superseded", "rejected", "running", "concluded"] as const;

export type Entry = {
  id: string;
  type: (typeof ENTRY_TYPES)[number];
  title: string;
  status: string;
  context: string;
  options: string[];
  choice: string;
  why: string;
  check_: string;
  decided_by: string | null;
  body: string;
  date: number;
  created_by: string;
  created_at: number;
  updated_at: number;
};

const reindex = (db: Db, e: Entry) =>
  index(db, "journal", `journal:${e.id}`, e.title, [e.context, e.choice, e.why, e.body].filter(Boolean).join("\n"));

export function getEntry(db: Db, id: string): Entry | null {
  return journal.get(db, id) ?? null;
}

export function listEntries(db: Db, o: { type?: string; status?: string } = {}): Entry[] {
  return journal.list(
    db,
    { type: (o.type || undefined) as Entry["type"] | undefined, status: o.status || undefined },
    { order: [["date", "desc"]] },
  );
}

export type NewEntry = {
  id?: string;
  type: Entry["type"];
  title: string;
  status?: string;
  context?: string;
  options?: string[];
  choice?: string;
  why?: string;
  check?: string;
  decided_by?: string | null;
  body?: string;
  date?: unknown;
  /** For a ruling: the rule it makes (domain, scope, statement…). */
  rule?: Omit<NewRule, "source" | "journal">;
};

export function createEntry(db: Db, actor: Actor, e: NewEntry): Entry {
  if (!ENTRY_TYPES.includes(e.type)) throw new MemoryError(`type is ${ENTRY_TYPES.join(", ")}`);
  if (!e.title?.trim()) throw new MemoryError("an entry needs a title");
  if (e.status && !ENTRY_STATUSES.includes(e.status as never)) throw new MemoryError(`status is ${ENTRY_STATUSES.join(", ")}`);
  return tx(db, () => {
    const prefix = { decision: "d", ruling: "r", experiment: "x" }[e.type];
    const id = e.id ?? newId(`${prefix}`, (x) => Boolean(getEntry(db, x)));
    if (getEntry(db, id)) throw new MemoryError(`journal entry ${id} already exists`);
    const now = nowMs();
    journal.insert(db, {
      id,
      type: e.type,
      title: e.title.trim(),
      status: e.status ?? (e.type === "experiment" ? "running" : "accepted"),
      context: e.context ?? "",
      options: e.options ?? [],
      choice: e.choice ?? "",
      why: e.why ?? "",
      check_: e.check ?? "",
      decided_by: e.decided_by ?? null,
      body: e.body ?? "",
      date: toMs(e.date, "date") ?? now,
      created_by: actor,
      created_at: now,
      updated_at: now,
    });
    const entry = getEntry(db, id) as Entry;
    reindex(db, entry);
    event(db, actor, "journal_created", null, { entry: id, type: e.type });
    if (e.rule) throw new MemoryError("a ruling's rule is made with recordRuling");
    return entry;
  });
}

/** createEntry, then the ruling's rule (accepted when you made it), linked both ways. */
export function recordRuling(db: Db, actor: Actor, e: NewEntry & { rule: Omit<NewRule, "source" | "journal"> }) {
  const entry = createEntry(db, actor, { ...e, type: "ruling", rule: undefined });
  const rule = createRule(db, actor, {
    ...e.rule,
    source: "explicit_ruling",
    kind: "ruling",
    journal: entry.id,
    evidence: e.rule.evidence ?? [`journal:${entry.id}`],
  });
  return { entry, rule };
}

const PATCHABLE = ["title", "status", "context", "options", "choice", "why", "check_", "decided_by", "body"] as const;

export function patchEntry(db: Db, actor: Actor, id: string, p: Record<string, unknown>): Entry {
  return tx(db, () => {
    const old = getEntry(db, id);
    if (!old) throw new MemoryError(`no journal entry ${id}`);
    const patch = { ...p };
    if ("check" in patch) {
      patch.check_ = patch.check;
      delete patch.check;
    }
    for (const k of Object.keys(patch)) if (!PATCHABLE.includes(k as never)) throw new MemoryError(`can't change journal field ${k}`);
    if (patch.status && !ENTRY_STATUSES.includes(patch.status as never)) throw new MemoryError(`status is ${ENTRY_STATUSES.join(", ")}`);
    const next = { ...old, ...patch } as Entry;
    journal.patch(db, id, {
      title: next.title,
      status: next.status,
      context: next.context,
      options: next.options,
      choice: next.choice,
      why: next.why,
      check_: next.check_,
      decided_by: next.decided_by,
      body: next.body,
      updated_at: nowMs(),
    });
    const entry = getEntry(db, id) as Entry;
    reindex(db, entry);
    event(db, actor, "journal_updated", null, { entry: id, fields: Object.keys(patch) });
    return entry;
  });
}

export function deleteEntry(db: Db, actor: Actor, id: string): Entry {
  return tx(db, () => {
    const e = getEntry(db, id);
    if (!e) throw new MemoryError(`no journal entry ${id}`);
    const linked = rules.list(db, { journal: id, status: "accepted" });
    if (linked.length)
      throw new MemoryError(
        `accepted rules come from this entry (${linked.map((r) => r.id).join(", ")}); retire them or mark the entry superseded`,
      );
    journal.remove(db, id);
    unindex(db, "journal", `journal:${id}`);
    event(db, actor, "journal_deleted", null, { entry: e });
    return e;
  });
}
