// Full-text search over everything Radar remembers (SQLite FTS5, BM25 ranking, porter stemming). Each record kind
// indexes itself when it's written; nothing here calls a model. This is how context stays small: the context compiler
// and agents fetch the few records that match a task instead of loading memory wholesale.
import type { Db } from "../data/db.ts";
import { type Hit, searchIndex } from "../data/queries/search.ts";
import * as searchDocs from "../data/tables/search.ts";

export type { Hit };

export function index(db: Db, kind: string, ref: string, title: string, body: string): void {
  searchDocs.removeWhere(db, { kind, ref });
  searchDocs.insert(db, { kind, ref, title, body: body.slice(0, 200_000) });
}

export function unindex(db: Db, kind: string, ref: string): void {
  searchDocs.removeWhere(db, { kind, ref });
}

const STOP = new Set(
  "a an and are as at be but by do for from has have how i if in into is it its me my no not of on or our so than that the their them then there these they this to was we what when where which who why will with you your".split(
    " ",
  ),
);

/** Turns free text into a safe FTS5 query: words only (no operators a user or agent could trip on), stop words
 * dropped, each a prefix match, OR-ed so BM25 ranks by how many match. */
export function toQuery(text: string): string | null {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !STOP.has(w));
  const uniq = [...new Set(words)].slice(0, 24);
  return uniq.length ? uniq.map((w) => `"${w}"*`).join(" OR ") : null;
}

export function search(db: Db, text: string, o: { kinds?: string[]; limit?: number } = {}): Hit[] {
  const q = toQuery(text);
  if (!q) return [];
  const kinds = o.kinds?.length ? o.kinds : null;
  return searchIndex(db, q, kinds, o.limit ?? 10);
}
