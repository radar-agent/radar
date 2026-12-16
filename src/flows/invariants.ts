// The flows module's invariant (INVARIANT_RULES): a run never sits on a step whose ticket is over.
import type { Invariant } from "../audit/invariant.ts";
import { nowMs } from "../lib/time.ts";
import { endedTicketSteps } from "./data/flow-steps.ts";

const WAIT = 15 * 60_000;

export const FLOWS_INVARIANTS: Invariant[] = [
  {
    id: "flow-moves",
    says: "A flow's run leaves a step once the step's ticket is done or cancelled: it takes an exit, or stops as stuck and the lead hears. It never waits on work that's over.",
    incident: "keeps a run from waiting silently on a ticket that finished, with nobody told",
    check(db, since, _s) {
      const now = nowMs();
      return endedTicketSteps(db)
        .filter((r) => r.at >= since && now - r.at > WAIT)
        .map((r) => ({
          invariant: "flow-moves",
          at: r.at,
          seq: r.seq,
          what: `run ${r.run} is still on ${r.step}, whose ticket ${r.ticket} was ${r.status} ${Math.round((now - r.at) / 60_000)} min ago`,
        }));
    },
  },
];
