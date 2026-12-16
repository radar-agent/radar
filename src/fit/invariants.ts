// The fit module's invariant (INVARIANT_RULES): every agent run the conductor starts has its routing decision in the
// event log, since learning abilities and comparing ways of choosing (docs/plans/matching.md, "Logging every choice")
// read nothing else.
import type { Invariant } from "../audit/invariant.ts";
import { nowMs } from "../lib/time.ts";
import { runsWithoutChoice } from "./data/work.ts";

/** How long after a run's start its decision may be recorded: the start (a checkout, a pane) comes first. */
const WITHIN = 10 * 60_000;

export const FIT_INVARIANTS: Invariant[] = [
  {
    id: "route-logged",
    says: "Every agent run the conductor starts records its routing decision (route_chosen): what it chose among, the pick, and the chance the pick had.",
    incident: "keeps runs from being started on a configuration nothing can later say how it was chosen",
    check(db, since, _s) {
      const now = nowMs();
      return runsWithoutChoice(db, since, WITHIN)
        .filter((r) => now - r.started_at > WITHIN)
        .map((r) => ({
          invariant: "route-logged",
          at: r.started_at,
          seq: r.seq,
          what: `${r.ticket}'s run ${r.epoch} started on ${r.route} with no routing decision recorded`,
        }));
    },
  },
];
