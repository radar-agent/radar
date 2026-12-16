// The ingest module's invariant (INVARIANT_RULES, src/audit/invariant.ts): a meeting is read once, so what it promised,
// decided and taught is recorded once.
import type { Invariant } from "../audit/invariant.ts";
import * as events from "../data/tables/events.ts";

export const INGEST_INVARIANTS: Invariant[] = [
  {
    id: "meeting-read-once",
    says: "A meeting's source is read once: one `meeting_read` for it, so its commitments, decisions and beliefs are written once. A second reader skips a source another is reading or has read (src/ingest/claims.ts).",
    incident:
      "`radar ingest <file>` and the conductor's ingest tab read the same file at once, and every commitment, decision and belief from it was recorded twice",
    check(db, since) {
      const first = new Map<string, number>();
      return events.list(db, { kind: "meeting_read" }, { order: [["seq", "asc"]] }).flatMap((e) => {
        const source = String(e.payload.source ?? "");
        const earlier = first.get(source);
        if (earlier === undefined) {
          first.set(source, e.seq);
          return [];
        }
        return e.at >= since
          ? [{ invariant: "meeting-read-once", at: e.at, seq: e.seq, what: `${source} was read again (first read at event ${earlier})` }]
          : [];
      });
    },
  },
];
