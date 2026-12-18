// The flows module's invariant (INVARIANT_RULES): a run never waits on a ticket whose work is over.
import type { Invariant } from "../audit/invariant.ts";
import { nowMs } from "../lib/time.ts";
import { endedTicketExecs } from "./data/wf-execs.ts";

const WAIT = 15 * 60_000;

export const FLOWS_INVARIANTS: Invariant[] = [
  {
    id: "flow-moves",
    says: "A workflow's agent node ends once its ticket is done or cancelled: the run goes on by that outcome, or stops as stuck and the lead hears. It never waits on work that's over.",
    incident: "keeps a run from waiting silently on a ticket that finished, with nobody told",
    check(db, since, _s) {
      const now = nowMs();
      return endedTicketExecs(db)
        .filter((r) => r.at >= since && now - r.at > WAIT)
        .map((r) => ({
          invariant: "flow-moves",
          at: r.at,
          seq: r.seq,
          what: `run ${r.run} is still on ${r.node}, whose ticket ${r.ticket} was ${r.status} ${Math.round((now - r.at) / 60_000)} min ago`,
        }));
    },
  },
];
