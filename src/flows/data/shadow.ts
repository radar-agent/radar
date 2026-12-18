// What the development workflow said beside each decision the loop's code made (`loop_shadow` events), for
// `radar flow shadow`.

import { type Db, stmt } from "../../data/db.ts";

export type ShadowRow = { ticket: string | null; at: number; payload: string };

/** The `loop_shadow` events since `since`, oldest first. */
export const since = (db: Db, from: number): ShadowRow[] =>
  stmt(db, "SELECT ticket, at, payload FROM events WHERE kind = 'loop_shadow' AND at >= ? ORDER BY seq").all(from) as ShadowRow[];
