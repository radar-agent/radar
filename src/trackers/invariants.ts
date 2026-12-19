// The trackers module's invariant (INVARIANT_RULES, src/audit/invariant.ts): a ticket's work gets one issue filed for
// it, never a second beside the first.
import type { Invariant } from "../audit/invariant.ts";
import * as events from "../data/tables/events.ts";

export const TRACKER_INVARIANTS: Invariant[] = [
  {
    id: "issue-filed-once",
    says: "A ticket gets at most one issue filed for it, unless its links were taken off in between (`issue_unlinked`). Filing or linking first claims the ticket, and a ticket whose work already finishes an issue isn't given another (src/trackers/issues.ts).",
    incident:
      "`radar new` filed a Linear issue for a new ticket while the conductor's filer filed another for the same ticket in the same seconds, and 15 tickets were each given two",
    check(db, since) {
      const filed = new Map<string, number>();
      return events.list(db, { kind: ["issue_created", "issue_unlinked"] }, { order: [["seq", "asc"]] }).flatMap((e) => {
        const t = e.ticket ?? "";
        if (e.kind === "issue_unlinked") {
          filed.delete(t);
          return [];
        }
        const earlier = filed.get(t);
        filed.set(t, e.seq);
        return earlier !== undefined && e.at >= since
          ? [
              {
                invariant: "issue-filed-once",
                at: e.at,
                seq: e.seq,
                what: `${t} was given ${String(e.payload.key)} though event ${earlier} had filed one for it already`,
              },
            ]
          : [];
      });
    },
  },
];
