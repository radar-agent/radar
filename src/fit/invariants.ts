// The fit module's invariants (INVARIANT_RULES): every agent run the conductor starts has its routing decision in the
// event log, since learning abilities and comparing ways of choosing (docs/plans/matching.md, "Logging every choice")
// read nothing else; while fit chooses, no run starts on a configuration below its floor; and work nothing clears
// isn't sent straight to a worker.
import type { Invariant } from "../audit/invariant.ts";
import { nowMs } from "../lib/time.ts";
import { eventsOf, routeChoices, runsWithoutChoice } from "./data/work.ts";
import { fitLogOf } from "./log.ts";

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
  {
    id: "fit-floor",
    says: "While fit chooses (radar fit routing on), no run starts on a configuration whose cautious chance of success is below its floor, unless nothing cleared the floor (no-fit) or the run is an experiment's arm.",
    incident: "keeps work from going to a configuration Radar's own numbers say is likely to fail it",
    check(db, since, _s) {
      return routeChoices(db, since).flatMap((c) => {
        const log = fitLogOf(c.choice);
        if (log?.mode !== "on" || log.noFit) return [];
        const ran = log.candidates.find((x) => x.route === c.choice.route);
        if (!ran || ran.cleared) return [];
        if (c.choice.advisors?.some((a) => a.by !== "fit" && a.tag)) return [];
        return [
          {
            invariant: "fit-floor",
            at: c.at,
            seq: c.seq,
            what: `${c.ticket} started on ${ran.route}, whose p20 chance ${ran.p20} is below its ${log.floor} floor, while ${log.candidates
              .filter((x) => x.cleared)
              .map((x) => x.route)
              .join(", ")} cleared it`,
          },
        ];
      });
    },
  },
  {
    id: "fit-no-fit-held",
    says: "While fit chooses (radar fit routing on), work no configuration clears never starts on a worker as it is: it's reduced, split or stopped first, and runs as it is only after the stop rules ended its recursion and the person or the lead chose to run it (fit_run_anyway).",
    incident: "keeps work above every configuration's reach from being sent to a worker that's likely to fail it",
    check(db, since, _s) {
      return routeChoices(db, since).flatMap((c) => {
        const log = fitLogOf(c.choice);
        if (log?.mode !== "on" || !log.noFit) return [];
        if (eventsOf(db, c.ticket, ["fit_run_anyway"]).some((e) => e.at <= c.at)) return [];
        return [
          {
            invariant: "fit-no-fit-held",
            at: c.at,
            seq: c.seq,
            what: `${c.ticket} started on ${c.choice.route} though nothing cleared it (no-fit), and no one chose to run it as it is after reducing and splitting stopped`,
          },
        ];
      });
    },
  },
];
