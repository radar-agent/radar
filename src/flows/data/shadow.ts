// What the development workflow said beside each decision the loop's code made (`loop_shadow` events), for
// `radar flow shadow`.

import { type Db, stmt } from "../../data/db.ts";

export type ShadowRow = { ticket: string | null; at: number; payload: string };

/** The `loop_shadow` events since `since`, oldest first. */
export const since = (db: Db, from: number): ShadowRow[] =>
  stmt(db, "SELECT ticket, at, payload FROM events WHERE kind = 'loop_shadow' AND at >= ? ORDER BY seq").all(from) as ShadowRow[];

/** The last `loop_shadow` event of a ticket's decision `at` (checks, gate, step-back, land), if any. */
export const lastOf = (db: Db, ticket: string | null, at: string): ShadowRow | undefined =>
  stmt(
    db,
    "SELECT ticket, at, payload FROM events WHERE kind = 'loop_shadow' AND ticket IS ? AND json_extract(payload, '$.at') = ? ORDER BY seq DESC LIMIT 1",
  ).get(ticket, at) as ShadowRow | undefined;
