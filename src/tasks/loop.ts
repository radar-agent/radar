// The development loop's decisions as rules, its limits as params, and who runs it (docs/plans/workflow-language.md,
// "The development loop as a workflow"). Each decision is a pure function of what was counted (its facts) and its
// limits (its params): the node of a ticket's development workflow that stands for it decides by its rule with the
// node's params. Every decision is reported to LOOP_DECISIONS, which keep it; an observer never changes what the loop
// does, and one that throws is ignored.
//
// Who runs a ticket's loop: a runner a module adds (LOOP_RUNNERS; the flows module runs it as a workflow). With no
// runner, nothing checks, reviews or delivers a hand-back: it waits in review for the person, and PRs are only read.

import type { Db } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { point } from "../lib/modules.ts";
import type { WorkerCtx } from "./finish.ts";

/** Every limit of the loop, by the node that holds it, at the values Radar runs with when nothing sets them. */
export const LOOP_DEFAULTS = {
  /** Radar's code checks: failures before work that moves up goes to a stronger model. */
  checks: { tries: 2 },
  /** The review gate. `rounds`: blocked reviews before the next blocked one steps back instead (a third). `scope`:
   *  what a review after the first reads (the setting gateScope). `reviewers`: how many models review.
   *  `configurations`: only these of the reviewer role's configurations review (`harness/connection/model`, a prefix
   *  matches; none: any). `blocks`: the kinds of confirmed finding that block. `exclude`: path prefixes left out of
   *  the review, beside lockfiles, vendored and generated files. Minutes a review, and a finding's verification, may
   *  take. */
  gate: {
    rounds: 2,
    scope: "branch" as "branch" | "since-last-pass",
    reviewers: 2,
    configurations: [] as string[],
    blocks: ["correctness", "security", "tests"],
    exclude: [] as string[],
    reviewMinutes: 20,
    verifyMinutes: 10,
  },
  /** A PR's rounds: a review finding back after this many rounds on it, a check still failing after this many, or this
   *  many rounds in all, and the PR steps back. `skip`: PR labels that hold it (no step-back while one is on; the
   *  setting stepBackSkip). */
  "step-back": { findingBack: 1, checkFailing: 2, rounds: 3, skip: [] as string[] },
  /** Landing locally: rebase rounds for a change that doesn't apply cleanly. */
  land: { rounds: 2 },
  /** Opening the PR (or pushing a round to it). `draft`: open it as a draft (the setting prOpen). `hookRerun`: times
   *  the push runs the repo's pre-push hook again when it refuses, before a round (a flaky spec). `hookRetries`: rounds
   *  for the hook refusing the push, before it goes to the person. */
  deliver: { draft: false, hookRetries: 2, hookRerun: 1 },
  /** Following the PR. `on`: the kinds of finding that start a round (the setting prShepherdOn, or the PR's own
   *  list). `escalateAfter`: rounds a finding survives before the lead decides it instead. `rerun`: failing checks run
   *  again once on their commit before a round is spent on them: those the git host says failed on its runner before
   *  the code ran (`infra`), every one (`all`), or none. */
  pr: { on: [] as string[], escalateAfter: 2, rerun: "infra" as "none" | "infra" | "all" },
};
export type LoopLimitsAt = keyof typeof LOOP_DEFAULTS;
export type LoopLimits<A extends LoopLimitsAt> = (typeof LOOP_DEFAULTS)[A];

/** What the code counted for one decision. */
export type LoopFacts = {
  checks: { misses: number };
  gate: { blockedBefore: number; back: boolean };
  "step-back": { findingRounds: number; checkRounds: number; rounds: number; labels?: string[] };
  land: { rounds: number };
};
/** The loop's decisions: the limits with a rule. */
export type LoopAt = keyof LoopFacts;
export type LoopParams<A extends LoopAt> = LoopLimits<A>;
export const LOOP_AT: LoopAt[] = ["checks", "gate", "step-back", "land"];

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

/** Where a workflow that runs a ticket's loop decided, with the params its node gave. */
export type GraphAt = { workflow: string; version: number; run: string; node: string; params: Record<string, unknown> };

/** One decision of the loop: where, on which ticket, from what, and what it chose (`chose`), with the limits the
 *  person's settings changed from LOOP_DEFAULTS (`set`) and, when a workflow's node decided, where (`graph`). */
export type LoopDecision<A extends LoopAt = LoopAt> = {
  at: A;
  ticket: string | null;
  facts: LoopFacts[A];
  chose: string;
  set?: Partial<LoopParams<A>>;
  graph?: GraphAt;
};

/** Observers of the loop's decisions, called after each (the flows module keeps them). */
export const LOOP_DECISIONS = point<(db: Db, d: LoopDecision) => void>("loop-decisions");

/** Decides by the rule, with today's limits, what the person's settings change of them (`set`), and the deciding
 *  node's params (`graph`) over both. Every observer hears the decision. */
export function decide<A extends LoopAt>(
  db: Db,
  at: A,
  ticket: string | null,
  facts: LoopFacts[A],
  set: Partial<LoopParams<A>> = {},
  graph?: GraphAt,
): string {
  const rule = LOOP_RULES[at] as unknown as (f: LoopFacts[A], p: Record<string, unknown>) => string;
  const chose = rule(facts, { ...LOOP_DEFAULTS[at], ...set, ...(graph?.params ?? {}) });
  for (const o of LOOP_DECISIONS.list()) {
    try {
      o(db, {
        at,
        ticket,
        facts,
        chose,
        ...(Object.keys(set).length ? { set } : {}),
        ...(graph ? { graph } : {}),
      } as LoopDecision);
    } catch {
      // An observer never changes the loop.
    }
  }
  return chose;
}

/** A gated hand-back to settle now: the run's checkout (`cwd`), its claim, what it handed back, and a
 *  heartbeat to promise the claim past a long step. `spent` once something handed the ticket on (to the queue, the
 *  person or done), so no work node takes the same hand-back twice. */
export type LoopPlace = {
  ticket: string;
  epoch: number;
  cwd: string;
  handoff: string;
  beat: (ms?: number) => void;
  log: Logger;
  spent: boolean;
  /** The work node that took it, once one has. */
  taken?: number;
};

/** A runner of the development loop (the flows module's workflows). */
export type LoopRunner = {
  id: string;
  /** Whether it runs this ticket's loop: its gated hand-backs and its PR's rounds are then its own. */
  owns(db: Db, ticket: string): boolean;
  /** The limits the ticket's run gives `at` (its node's params), or null: today's limits then. */
  limits?(db: Db, ticket: string, at: LoopLimitsAt): Record<string, unknown> | null;
  /** A ticket was claimed: a runner decides here which workflow runs it. */
  claimed?(db: Db, ticket: string): void;
  /** A gated hand-back of a ticket it owns: true when it settled it. */
  handBack?(c: WorkerCtx, place: LoopPlace): boolean;
  /** Each conductor pass, and after each read of the PRs: moves what it runs on, and takes up tickets and followed
   *  PRs that have no run. */
  pass?(c: { db: Db; home: Home } & Partial<WorkerCtx>): void;
};
export const LOOP_RUNNERS = point<LoopRunner>("loop-runners");

const quiet = <T>(f: () => T, or: T): T => {
  try {
    return f();
  } catch {
    return or;
  }
};

/** The runner that owns a ticket's loop, or null: nothing runs it. */
export function loopOwner(db: Db, ticket: string | null): LoopRunner | null {
  if (!ticket) return null;
  return LOOP_RUNNERS.list().find((r) => quiet(() => r.owns(db, ticket), false)) ?? null;
}

/** Whether anything runs the development loop: without a runner, hand-backs wait in review unchecked. */
export const loopRuns = (): boolean => LOOP_RUNNERS.list().length > 0;

/** A limit group as the loop runs it for a ticket: today's values, what the person's settings change (`set`), and what
 *  the ticket's runner gives. */
export function limitsFor<A extends LoopLimitsAt>(db: Db, ticket: string | null, at: A, set: Partial<LoopLimits<A>> = {}): LoopLimits<A> {
  const own = ticket ? quiet(() => loopOwner(db, ticket)?.limits?.(db, ticket, at) ?? null, null) : null;
  return { ...LOOP_DEFAULTS[at], ...set, ...(own ?? {}) } as LoopLimits<A>;
}

/** Tells every runner a ticket was claimed. */
export function loopClaimed(db: Db, ticket: string): void {
  for (const r of LOOP_RUNNERS.list()) quiet(() => r.claimed?.(db, ticket), undefined);
}

/** Which development workflow the person's rules choose for a stream and repo (the workflows module), or null: the
 *  default, `development`. */
export type LoopChoice = { workflow?: string; by?: string };
export const LOOP_CHOICE = point<(db: Db, q: { stream: string | null; repo: string | null }) => LoopChoice | null>("loop-choice");

export const DEFAULT_LOOP = { workflow: "development" };

/** The rules' choice for a stream and repo: the first answer that names a workflow, else the default. */
export function loopChoice(db: Db, q: { stream: string | null; repo: string | null }): { workflow: string; by: string | null } {
  for (const f of LOOP_CHOICE.list()) {
    const c = quiet(() => f(db, q), null);
    if (c?.workflow) return { workflow: c.workflow, by: c.by ?? null };
  }
  return { workflow: DEFAULT_LOOP.workflow, by: null };
}
