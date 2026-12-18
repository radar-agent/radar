// The development loop's decisions as rules (docs/plans/workflow-language.md, "The development loop as a workflow"):
// each is a pure function of what the code counted (its facts) and its limits (its params), so the code that runs the
// loop and the node that stands for it in a workflow decide by the same rule. The code decides with LOOP_DEFAULTS and
// reports each decision to LOOP_DECISIONS, where a module may compare it with what a workflow's params would choose. An
// observer never changes what the code does, and one that throws is ignored.
import type { Db } from "../data/db.ts";
import { point } from "../lib/modules.ts";

/** Each decision's limits, at the values the loop runs with. */
export const LOOP_DEFAULTS = {
  /** Radar's code checks: failures before work that moves up goes to a stronger model. */
  checks: { tries: 2 },
  /** The review gate: blocked reviews before the next blocked one steps back instead (a third). `scope`: what a review
   *  after the first reads (the setting gateScope). */
  gate: { rounds: 2, scope: "branch" as "branch" | "since-last-pass" },
  /** A PR's rounds: a review finding back after this many rounds on it, a check still failing after this many, or this
   *  many rounds in all, and the PR steps back. `skip`: PR labels that hold it (no step-back while one is on; the
   *  setting stepBackSkip). */
  "step-back": { findingBack: 1, checkFailing: 2, rounds: 3, skip: [] as string[] },
  /** Landing locally: rebase rounds for a change that doesn't apply cleanly. */
  land: { rounds: 2 },
};
export type LoopAt = keyof typeof LOOP_DEFAULTS;
export type LoopParams<A extends LoopAt> = (typeof LOOP_DEFAULTS)[A];

/** What the code counted for one decision. */
export type LoopFacts = {
  checks: { misses: number };
  gate: { blockedBefore: number; back: boolean };
  "step-back": { findingRounds: number; checkRounds: number; rounds: number; labels?: string[] };
  land: { rounds: number };
};

/** Each decision's rule: what it chooses from its facts and params. */
export const LOOP_RULES: { [A in LoopAt]: (f: LoopFacts[A], p: LoopParams<A>) => string } = {
  checks: (f, p) => (f.misses >= p.tries ? "move-up" : "retry"),
  gate: (f, p) => (f.back || f.blockedBefore >= p.rounds ? "step-back" : "round"),
  "step-back": (f, p) =>
    (f.labels ?? []).some((l) => (p.skip ?? []).includes(l))
      ? "round"
      : f.findingRounds >= p.findingBack
        ? "finding-back"
        : f.checkRounds >= p.checkFailing
          ? "check-failing"
          : f.rounds >= p.rounds
            ? "budget"
            : "round",
  land: (f, p) => (f.rounds < p.rounds ? "rebase-round" : "stop"),
};

/** One decision the loop's code made: where, on which ticket, from what, and what it chose. `set`: the limits the
 *  person's settings changed from LOOP_DEFAULTS for it. */
export type LoopDecision<A extends LoopAt = LoopAt> = {
  at: A;
  ticket: string | null;
  facts: LoopFacts[A];
  chose: string;
  set?: Partial<LoopParams<A>>;
};

/** Observers of the loop's decisions, called after each (the flows module compares them with its development
 *  workflow). */
export const LOOP_DECISIONS = point<(db: Db, d: LoopDecision) => void>("loop-decisions");

/** Decides by the rule with today's limits (and what the person's settings change of them, `set`), and tells every
 *  observer. */
export function decide<A extends LoopAt>(
  db: Db,
  at: A,
  ticket: string | null,
  facts: LoopFacts[A],
  set: Partial<LoopParams<A>> = {},
): string {
  const chose = LOOP_RULES[at](facts, { ...LOOP_DEFAULTS[at], ...set });
  for (const o of LOOP_DECISIONS.list()) {
    try {
      o(db, { at, ticket, facts, chose, ...(Object.keys(set).length ? { set } : {}) } as LoopDecision);
    } catch {
      // An observer never changes the loop.
    }
  }
  return chose;
}
