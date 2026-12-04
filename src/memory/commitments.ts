// Commitments: promises made somewhere (a meeting, a thread), with who owes them, by when, and the line they came
// from. They're why meetings are worth reading at all: each one can come due, and the clock (src/conductor/clock.ts) wakes the
// lead before it does, not after.
import { type Actor, type Db, event } from "../data/db.ts";
import * as commitments from "../data/tables/commitments.ts";
import { newId } from "../lib/ids.ts";
import { nowMs, parseWhen } from "../lib/time.ts";
import { MemoryError } from "./notes.ts";
import { index, unindex } from "./search.ts";

export const COMMITMENT_STATUSES = ["open", "done", "dropped"] as const;
export type CommitmentStatus = (typeof COMMITMENT_STATUSES)[number];
export type Commitment = {
  id: string;
  text: string;
  owner: string;
  mine: boolean;
  due_at: number | null;
  status: CommitmentStatus;
  source: string | null;
  quote: string;
  ticket: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
  done_at: number | null;
};
export type NewCommitment = {
  id?: string;
  text: string;
  owner: string;
  mine?: boolean;
  due?: unknown;
  source?: string | null;
  quote?: string;
  ticket?: string | null;
};

type Row = Omit<Commitment, "mine"> & { mine: number };
const fromRow = (r: Row): Commitment => ({ ...r, mine: r.mine === 1 });
const reindex = (db: Db, c: Commitment) => index(db, "commitment", `commitment:${c.id}`, c.text, `${c.owner} ${c.quote}`);

export function getCommitment(db: Db, id: string): Commitment | null {
  const r = commitments.get(db, id);
  return r ? fromRow(r) : null;
}

export function listCommitments(db: Db, o: { status?: string; mine?: boolean; source?: string; dueBefore?: number } = {}): Commitment[] {
  return commitments.listOrdered(db, o).map(fromRow);
}

export function createCommitment(db: Db, actor: Actor, n: NewCommitment): Commitment {
  if (!n.text?.trim()) throw new MemoryError("a commitment needs its text: what was promised");
  if (!n.owner?.trim()) throw new MemoryError("a commitment needs an owner: who promised it");
  const id = n.id ?? newId("cm", (x) => Boolean(getCommitment(db, x)));
  const due = n.due === undefined || n.due === null || n.due === "" ? null : parseWhen(n.due, "due");
  const now = nowMs();
  commitments.insert(db, {
    id,
    text: n.text.trim(),
    owner: n.owner.trim(),
    mine: n.mine ? 1 : 0,
    due_at: due,
    source: n.source ?? null,
    quote: n.quote ?? "",
    ticket: n.ticket ?? null,
    created_by: actor,
    created_at: now,
    updated_at: now,
  });
  const c = getCommitment(db, id) as Commitment;
  reindex(db, c);
  event(db, actor, "commitment_added", n.ticket ?? null, { commitment: id, owner: c.owner, mine: c.mine, due: c.due_at, source: c.source });
  return c;
}

export function patchCommitment(db: Db, actor: Actor, id: string, p: Record<string, unknown>): Commitment {
  const old = getCommitment(db, id);
  if (!old) throw new MemoryError(`no commitment ${id}`);
  const allowed = ["text", "owner", "mine", "due", "due_at", "status", "ticket"];
  for (const k of Object.keys(p))
    if (!allowed.includes(k)) throw new MemoryError(`can't change a commitment's ${k} (${allowed.join(", ")})`);
  if (p.status !== undefined && !COMMITMENT_STATUSES.includes(p.status as never))
    throw new MemoryError(`status is ${COMMITMENT_STATUSES.join(", ")}`);
  const dueRaw = p.due ?? p.due_at;
  const due = dueRaw === undefined ? old.due_at : dueRaw === null || dueRaw === "" ? null : parseWhen(dueRaw, "due");
  const status = (p.status as CommitmentStatus | undefined) ?? old.status;
  const next = {
    text: (p.text as string | undefined)?.trim() || old.text,
    owner: (p.owner as string | undefined)?.trim() || old.owner,
    mine: p.mine === undefined ? old.mine : p.mine === true || p.mine === "true" || p.mine === 1,
    ticket: p.ticket === undefined ? old.ticket : (p.ticket as string | null),
  };
  const doneAt = status === "open" ? null : old.status === "open" ? nowMs() : old.done_at;
  commitments.patch(db, id, {
    text: next.text,
    owner: next.owner,
    mine: next.mine ? 1 : 0,
    due_at: due,
    status,
    ticket: next.ticket,
    done_at: doneAt,
    updated_at: nowMs(),
  });
  const c = getCommitment(db, id) as Commitment;
  reindex(db, c);
  event(db, actor, "commitment_updated", c.ticket, { commitment: id, fields: Object.keys(p), status });
  return c;
}

export function deleteCommitment(db: Db, actor: Actor, id: string): Commitment {
  const c = getCommitment(db, id);
  if (!c) throw new MemoryError(`no commitment ${id}`);
  commitments.remove(db, id);
  unindex(db, "commitment", `commitment:${id}`);
  event(db, actor, "commitment_deleted", null, { commitment: id });
  return c;
}
