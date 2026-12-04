// Queries for src/resources/ (the generic records API: `radar get`, the UI's /api/r/): reads shaped for a resource.

import { type Db, stmt } from "../db.ts";
import { OPEN } from "../sql.ts";
import { type RelationRow, table as relations } from "../tables/relations.ts";

/** The open tickets blocking `id` (a `blocks` edge into it from one not done or cancelled). */
export function openBlockerIds(db: Db, id: string): string[] {
  return (
    stmt(db, `SELECT r.src FROM relations r JOIN tickets b ON b.id = r.src WHERE r.dst = ? AND r.kind = 'blocks' AND b.${OPEN}`).all(
      id,
    ) as {
      src: string;
    }[]
  ).map((x) => x.src);
}

/** Every relation `ticket` is on, either end, by kind. */
export function relationsTouching(db: Db, ticket: string): RelationRow[] {
  return (stmt(db, "SELECT * FROM relations WHERE src = ? OR dst = ? ORDER BY kind").all(ticket, ticket) as Record<string, unknown>[]).map(
    relations.decode,
  );
}
