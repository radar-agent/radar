// Full-text search over the FTS5 index (src/memory/search.ts): BM25-ranked hits with a snippet.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";

export const Hit = Type.Object({
  kind: Type.String(),
  ref: Type.String(),
  title: Type.String(),
  snippet: Type.String(),
  score: Type.Number(),
});
export type Hit = Static<typeof Hit>;

/** Hits for an FTS5 query (already made safe by toQuery), of `kinds` when given, best first. */
export function searchIndex(db: Db, q: string, kinds: string[] | null, limit: number): Hit[] {
  return stmt(
    db,
    `SELECT kind, ref, title, snippet(search, 3, '[', ']', '…', 12) AS snippet, bm25(search, 0, 0, 4.0, 1.0) AS score
       FROM search WHERE search MATCH ? ${kinds ? `AND kind IN (${kinds.map(() => "?").join(",")})` : ""}
       ORDER BY score LIMIT ?`,
  ).all(q, ...(kinds ?? []), limit) as Hit[];
}
