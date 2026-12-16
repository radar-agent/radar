// One reader per source. A reading pass (`radar ingest <file>`, the conductor's ingest tab, a triage batch) claims each
// source before it runs the model on it, in one transaction, and skips what another live pass holds; the claim ends
// when the pass records what it read or gives up. A claim whose process is gone, or past `CLAIM_MS`, is free, so a
// crashed reader never holds a source for good. Recording is once per source as well (`markRead`), whatever the claims.
import { randomBytes } from "node:crypto";
import { type Db, tx } from "../data/db.ts";
import * as sources from "../data/tables/sources.ts";
import { pidAlive } from "../lib/lock.ts";
import { nowMs } from "../lib/time.ts";
import * as claims from "./data/ingest-claims.ts";

/** How long a live reader holds a source: past any one read's time limit, so only a hung pass loses its claim. */
export const CLAIM_MS = 60 * 60_000;

/** One reading pass: an id of its own (two passes in one process are two readers) and its process. */
export type Reader = { id: string; pid: number };
export const newReader = (): Reader => ({ id: randomBytes(6).toString("hex"), pid: process.pid });

const live = (r: claims.ClaimRow, now: number) => r.until > now && pidAlive(r.pid);

/** Claims each source not read yet and not held by another live reader; returns those it got, in order. */
export function claim(db: Db, reader: Reader, ids: string[], now = nowMs()): string[] {
  return tx(db, () =>
    ids.filter((id) => {
      const s = sources.get(db, id);
      if (!s || s.extracted_at) return false;
      const held = claims.get(db, id);
      if (held && held.holder !== reader.id && live(held, now)) return false;
      claims.put(db, { source: id, holder: reader.id, pid: reader.pid, at: now, until: now + CLAIM_MS });
      return true;
    }),
  );
}

/** Lets go of what `reader` still holds of `ids` (after a failed read; a recorded one is let go by `markRead`). */
export function release(db: Db, reader: Reader, ids: string[]): void {
  if (ids.length) claims.removeWhere(db, { source: ids, holder: reader.id });
}

/** The sources another live reader is reading now. */
export function held(db: Db, now = nowMs()): Set<string> {
  return new Set(
    claims
      .list(db)
      .filter((r) => live(r, now))
      .map((r) => r.source),
  );
}

/** Marks a source read, unless another pass already did; true when this call did. Call it inside the transaction that
 *  writes what was read, and write nothing when it says false: the source's items are recorded once. */
export function markRead(db: Db, id: string, at = nowMs()): boolean {
  const won = sources.patchWhere(db, { id, extracted_at: null }, { extracted_at: at }) === 1;
  claims.removeWhere(db, { source: id });
  return won;
}
