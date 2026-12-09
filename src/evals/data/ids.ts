// Ids for the evals module's records: a prefix and the next number (exp-3, imp-12).

import type { Db } from "../../data/db.ts";
import { stmt } from "../../data/db.ts";

/** `<prefix>-<n>`, one past the highest n in `table` (experiments or improvements). */
export function nextId(db: Db, table: "experiments" | "improvements", prefix: string): string {
  const r = stmt(db, `SELECT MAX(CAST(substr(id, ${prefix.length + 2}) AS INTEGER)) AS n FROM ${table}`).get() as { n: number | null };
  return `${prefix}-${(r.n ?? 0) + 1}`;
}
