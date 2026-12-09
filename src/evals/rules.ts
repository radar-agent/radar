// The evals module's invariants (INVARIANT_RULES, src/audit/invariant.ts): Radar changing itself stays inside the
// person's limits. Each reads the event log, never the code that wrote it.

import type { Invariant, Violation } from "../audit/invariant.ts";
import type { Db } from "../data/db.ts";
import { isPerson } from "../lib/actor.ts";
import { ALL, DEFAULT_LEVEL, LEVELS } from "./controls.ts";
import { eventsOf } from "./data/events.ts";
import { overBudget } from "./experiments.ts";

const v = (invariant: string, e: { at: number; seq: number }, what: string): Violation => ({ invariant, at: e.at, seq: e.seq, what });
const CONTROLS = ["improve_level_set", "improve_pinned", "improve_unpinned", "improve_budget_set"];

/** Walks the controls and the changes in order, with the level and pins as they stood at each change. */
function walk(db: Db, at: (e: ReturnType<typeof eventsOf>[number], level: (role: string) => number, pinned: Set<string>) => void) {
  const levels = new Map<string, number | null>();
  const pinned = new Set<string>();
  const level = (role: string) => levels.get(role) ?? levels.get(ALL) ?? DEFAULT_LEVEL;
  for (const e of eventsOf(db, [...CONTROLS, "improvement_applied", "improvement_proposed"])) {
    const role = String(e.p.role ?? "");
    if (e.kind === "improve_level_set") {
      const l = e.p.level === null ? null : LEVELS.indexOf(e.p.level as (typeof LEVELS)[number]);
      levels.set(role, l);
    } else if (e.kind === "improve_pinned") pinned.add(role);
    else if (e.kind === "improve_unpinned") pinned.delete(role);
    else at(e, level, pinned);
  }
}

export const EVALS_INVARIANTS: Invariant[] = [
  {
    id: "improve-limits-are-the-persons",
    says: "Only the person changes Radar's limits on improving itself: the level, pins and the exploration budget.",
    incident: "guards the self-improvement controls: an agent that could change them would set its own limits",
    check(db, since) {
      return eventsOf(db, CONTROLS)
        .filter((e) => e.at >= since && !isPerson(e.actor))
        .map((e) => v(this.id, e, `${e.actor} changed the improvement controls (${e.kind} ${JSON.stringify(e.p)})`));
    },
  },
  {
    id: "improve-respects-pins-and-level",
    says: "Radar applies no change to a pinned role, none to a role whose level is off, and at propose only the person's accepting applies one.",
    incident: "guards the self-improvement controls: pins and the level are the person's gates",
    check(db, since) {
      const out: Violation[] = [];
      walk(db, (e, level, pinned) => {
        if (e.at < since) return;
        const role = String(e.p.role);
        const l = level(role);
        if (e.kind === "improvement_applied" && pinned.has(role)) out.push(v(this.id, e, `${e.p.id} changed ${role}, which was pinned`));
        else if (l === 0) out.push(v(this.id, e, `${e.p.id} (${e.kind}) changed ${role} while its level was off`));
        else if (e.kind === "improvement_applied" && l === 1 && !(e.p.accepted === true && isPerson(e.actor)))
          out.push(v(this.id, e, `${e.p.id} was applied to ${role} at level propose without the person accepting it`));
      });
      return out;
    },
  },
  {
    id: "improve-reported",
    says: "Every change Radar applies or proposes to itself carries its report: what was found, in numbers.",
    incident: "guards the self-improvement reports: the person hears of every change with its evidence",
    check(db, since) {
      return eventsOf(db, ["improvement_applied", "improvement_proposed"])
        .filter((e) => e.at >= since && !String(e.p.report ?? "").trim())
        .map((e) => v(this.id, e, `${e.p.id} changed ${e.p.role} with no report`));
    },
  },
  {
    id: "improve-within-budget",
    says: "Experiments' runs use no more of a connection's tokens over a week than the exploration budget allows, give or take the one run that crossed it.",
    incident: "guards the exploration budget: experiments run on the person's real work and usage",
    check(db, since) {
      return overBudget(db)
        .filter((o) => o.at >= since)
        .map((o) =>
          v(
            this.id,
            o,
            `challengers used ${Math.round(o.share * 100)}% of ${o.account}'s tokens over the last week (the budget is ${Math.round(o.budget * 100)}%)`,
          ),
        );
    },
  },
];
