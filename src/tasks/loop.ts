// The development loop's decisions as rules, its limits as params, and who runs it (docs/plans/workflow-language.md,
// "The development loop as a workflow"). Each decision is a pure function of what was counted (its facts) and its
// limits (its params), so the code that runs the loop and the node that stands for it in a workflow decide by the same
// rule. Every decision is reported to LOOP_DECISIONS, with the code's answer and, when a workflow runs the ticket's
// loop, the workflow's beside it, so either side can be compared with the other. An observer never changes what the
// loop does, and one that throws is ignored.
//
// Who runs a ticket's loop: Radar's code, or a runner a module adds (LOOP_RUNNERS; the flows module runs it as a
// workflow). A runner that owns a ticket takes its gated hand-backs and its PR's rounds; the code then neither decides
// nor acts for it, and acts only when the runner's nodes call the same functions it would.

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

/** One decision of the loop: where, on which ticket, from what, and what the code's rule chose (`chose`, with the
 *  limits the person's settings changed from LOOP_DEFAULTS, `set`). When a workflow runs the ticket's loop, `graph` is
 *  what its node chose with its params, and that's what the loop did. */
export type LoopDecision<A extends LoopAt = LoopAt> = {
  at: A;
  ticket: string | null;
  facts: LoopFacts[A];
  chose: string;
  set?: Partial<LoopParams<A>>;
  graph?: GraphAt & { chose: string };
};

/** Observers of the loop's decisions, called after each (the flows module keeps both answers). */
export const LOOP_DECISIONS = point<(db: Db, d: LoopDecision) => void>("loop-decisions");

/** Decides by the rule: with today's limits and what the person's settings change of them (`set`), or, when a
 *  workflow runs the ticket's loop (`graph`), with its node's params. Every observer hears both answers. */
export function decide<A extends LoopAt>(
  db: Db,
  at: A,
  ticket: string | null,
  facts: LoopFacts[A],
  set: Partial<LoopParams<A>> = {},
  graph?: GraphAt,
): string {
  const rule = LOOP_RULES[at] as unknown as (f: LoopFacts[A], p: Record<string, unknown>) => string;
  const chose = rule(facts, { ...LOOP_DEFAULTS[at], ...set });
  const g = graph ? rule(facts, { ...LOOP_DEFAULTS[at], ...set, ...graph.params }) : null;
  for (const o of LOOP_DECISIONS.list()) {
    try {
      o(db, {
        at,
        ticket,
        facts,
        chose,
        ...(Object.keys(set).length ? { set } : {}),
        ...(graph && g !== null ? { graph: { ...graph, chose: g } } : {}),
      } as LoopDecision);
    } catch {
      // An observer never changes the loop.
    }
  }
  return g ?? chose;
}

/** Who runs a ticket's loop, as the person's switch sets it per stream and repo: Radar's code alone, the code with the
 *  development workflow deciding beside it (shadow), or the workflow (graph), with the code's rule answering beside. */
export const LOOP_MODES = ["code", "shadow", "graph"] as const;
export type LoopMode = (typeof LOOP_MODES)[number];

/** A gated hand-back the code would review now: the run's checkout (`cwd`), its claim, what it handed back, and a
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

/** A runner of the development loop other than the code (the flows module's workflows). */
export type LoopRunner = {
  id: string;
  /** Whether it runs this ticket's loop: the code then leaves its gated hand-backs and its PR's rounds to it. */
  owns(db: Db, ticket: string): boolean;
  /** The limits the ticket's run gives `at` (its node's params), or null: the code's own then. */
  limits?(db: Db, ticket: string, at: LoopLimitsAt): Record<string, unknown> | null;
  /** A ticket was claimed: a runner that takes new tickets decides here whether it runs this one. */
  claimed?(db: Db, ticket: string): void;
  /** A gated hand-back of a ticket it owns: true when it took it (the code then does nothing more with it). */
  handBack?(c: WorkerCtx, place: LoopPlace): boolean;
  /** Each conductor pass, before it starts workers: moves what it runs on. */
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

/** The runner that owns a ticket's loop, or null: the code runs it. */
export function loopOwner(db: Db, ticket: string | null): LoopRunner | null {
  if (!ticket) return null;
  return LOOP_RUNNERS.list().find((r) => quiet(() => r.owns(db, ticket), false)) ?? null;
}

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

/** Which runner and development workflow the person's rules choose for a stream and repo (the workflows module), or
 *  null: the default (the graph, `development`). */
export type LoopChoice = { mode?: LoopMode; workflow?: string; by?: string };
export const LOOP_CHOICE = point<(db: Db, q: { stream: string | null; repo: string | null }) => LoopChoice | null>("loop-choice");

export const DEFAULT_LOOP: Required<Omit<LoopChoice, "by">> = { mode: "graph", workflow: "development" };

/** The rules' choice for a stream and repo: the first answer that sets each field, else the default. */
export function loopChoice(
  db: Db,
  q: { stream: string | null; repo: string | null },
): Required<Omit<LoopChoice, "by">> & { by: string | null } {
  let mode: LoopMode | undefined;
  let workflow: string | undefined;
  let by: string | null = null;
  for (const f of LOOP_CHOICE.list()) {
    const c = quiet(() => f(db, q), null);
    if (!c) continue;
    if (!mode && c.mode) {
      mode = c.mode;
      by = c.by ?? by;
    }
    if (!workflow && c.workflow) workflow = c.workflow;
  }
  return { mode: mode ?? DEFAULT_LOOP.mode, workflow: workflow ?? DEFAULT_LOOP.workflow, by };
}
