// Queries for src/identity/identity.ts: identity changes in the event log (payloads as stored), and what the gaps
// check counts beyond plain row counts.

import { type Db, stmt } from "../db.ts";

/** The newest event's seq. */
export function lastEventSeq(db: Db): number {
  return (stmt(db, "SELECT MAX(seq) AS s FROM events").get() as { s: number }).s;
}

/** Every identity change, newest first; payload is the stored JSON text. */
export function identityChanges(db: Db): { seq: number; at: number; actor: string; payload: string }[] {
  return stmt(db, "SELECT seq, at, actor, payload FROM events WHERE kind = 'identity_updated' ORDER BY seq DESC").all() as {
    seq: number;
    at: number;
    actor: string;
    payload: string;
  }[];
}

/** Identity change #seq's payload text, or undefined when there's no such change. */
export function identityChange(db: Db, seq: number): { payload: string } | undefined {
  return stmt(db, "SELECT payload FROM events WHERE seq = ? AND kind = 'identity_updated'").get(seq) as { payload: string } | undefined;
}

/** When Radar last learned something on the `me` note (null: never). */
export function newestMeBelief(db: Db): number | null {
  return (stmt(db, "SELECT MAX(recorded_at) AS t FROM beliefs WHERE note = 'me'").get() as { t: number | null }).t;
}
