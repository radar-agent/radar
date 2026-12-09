// The event log as the evals module's invariants read it: its own kinds, in order, payloads parsed.

import type { Db } from "../../data/db.ts";
import { stmt } from "../../data/db.ts";

export type EvalEvent = { seq: number; at: number; actor: string; kind: string; p: Record<string, unknown> };

/** Every event of these kinds, oldest first. */
export const eventsOf = (db: Db, kinds: string[]): EvalEvent[] =>
  (
    stmt(db, `SELECT seq, at, actor, kind, payload FROM events WHERE kind IN (${kinds.map(() => "?").join(",")}) ORDER BY seq`).all(
      ...kinds,
    ) as { seq: number; at: number; actor: string; kind: string; payload: string }[]
  ).map((r) => ({ seq: r.seq, at: r.at, actor: r.actor, kind: r.kind, p: JSON.parse(r.payload) as Record<string, unknown> }));
