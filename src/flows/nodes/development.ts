// The development loop's node types and the `development` workflow made of them (docs/plans/workflow-language.md,
// "The development loop as a workflow"). The conductor's code runs the loop; this workflow runs beside it in shadow:
// at each decision the code makes (src/tasks/loop.ts), the node that stands for it decides too, by the same rule with
// the live version's params, and both answers are kept (src/flows/shadow.ts). So these types never start: the one
// trigger fires nothing, and they belong in the development workflow only.

import { type TSchema, Type } from "typebox";
import { type Doc, FORMAT } from "../../lib/workflow-doc.ts";
import { NODE_API, type NodeType, type OutcomeSpec } from "../../nodes/types.ts";
import { LOOP_DEFAULTS, type LoopAt } from "../../tasks/loop.ts";

/** The workflow the loop's decisions are compared with. */
export const DEVELOPMENT = "development";

const ONLY_HERE = (c: { name?: string }) =>
  c.name === DEVELOPMENT
    ? []
    : [
        {
          code: "development-only",
          message: `the development loop's nodes belong in the ${DEVELOPMENT} workflow, which Radar's code runs (they're compared with it in shadow)`,
          level: "error" as const,
          fix: "use core/agent, core/script and core/switch for work of your own",
        },
      ];

const count = (about: string, minimum = 0) => Type.Optional(Type.Integer({ minimum, maximum: 20, description: about }));

/** One decision of the loop as a node: its params are that decision's limits, at today's values by default. */
function decision(
  at: LoopAt,
  id: string,
  meta: { title: string; summary: string; keywords: string[] },
  params: Record<string, string | TSchema>,
  outcomes: OutcomeSpec[],
): NodeType {
  const defaults = LOOP_DEFAULTS[at] as Record<string, unknown>;
  return {
    id,
    version: 1,
    api: NODE_API,
    kind: "development",
    title: meta.title,
    summary: meta.summary,
    category: "development",
    keywords: ["development", "loop", ...meta.keywords],
    use: "Only in the development workflow: change its params to change the limit it stands for.",
    avoid: "Anywhere else: it's never started, only compared with what the code decided.",
    examples: [{ about: "at today's limits", node: { type: `${id}@1`, params: limits(at) } }],
    // A param described in words is a count; any other is its own schema.
    params: Type.Object(
      Object.fromEntries(
        Object.entries(params).map(([k, about]) => [k, typeof about === "string" ? count(`${about} (today ${defaults[k]})`) : about]),
      ),
      { additionalProperties: false },
    ),
    outcomes,
    effects: ["writes"],
    validate: (_n, c) => ONLY_HERE(c),
  };
}

/** A decision's counted limits at today's values, as the shipped workflow sets them. The rest (skip, scope) stay unset,
 *  so they follow the person's settings until an edit sets them. */
const limits = (at: LoopAt): Record<string, number> =>
  Object.fromEntries(Object.entries(LOOP_DEFAULTS[at]).filter(([, v]) => typeof v === "number")) as Record<string, number>;

/** Which node type stands for each decision. */
export const LOOP_NODE: Record<LoopAt, string> = {
  checks: "core/checks",
  gate: "core/gate-review",
  "step-back": "core/step-back",
  land: "core/land",
};

export const checksNode = decision(
  "checks",
  LOOP_NODE.checks,
  {
    title: "Radar's checks",
    summary: "Radar's code checks on a change before review; a failure goes back to the worker, and moves up a model after `tries`.",
    keywords: ["checks", "escalate", "move up"],
  },
  { tries: "failures (checks and blocked reviews together) before work that moves up goes to a stronger model" },
  [
    { name: "passed", about: "the change passed" },
    { name: "retry", about: "it failed: back to the same worker" },
    { name: "move-up", about: "it failed `tries` times: back on a stronger model" },
  ],
);

export const gateReviewNode = decision(
  "gate",
  LOOP_NODE.gate,
  {
    title: "Review gate",
    summary: "Reviewers read the change and a verifier checks what they found; blocking findings go back for a round, or step back.",
    keywords: ["review", "gate", "findings", "verify"],
  },
  {
    rounds: "blocked reviews before the next one steps back instead",
    scope: Type.Optional(
      Type.Union([Type.Literal("branch"), Type.Literal("since-last-pass")], {
        description:
          "what a review after the first reads: the whole change (branch), or only what changed since the last review, with its findings (since-last-pass; the setting gateScope; today branch)",
      }),
    ),
  },
  [
    { name: "pass", about: "nothing blocking" },
    { name: "round", about: "blocking findings: back for a round" },
    { name: "step-back", about: "blocked after `rounds` rounds, or a fixed finding came back" },
  ],
);

export const stepBackNode = decision(
  "step-back",
  LOOP_NODE["step-back"],
  {
    title: "Step back?",
    summary: "On each read of a PR with findings: another round, or a step-back because it isn't converging.",
    keywords: ["step back", "converging", "rounds", "pr"],
  },
  {
    findingBack: "rounds on a review finding after which its coming back steps back",
    checkFailing: "rounds on a failing check after which it steps back",
    rounds: "rounds in all before it steps back",
    skip: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        description: "PR labels that hold it: while one is on, another round and never a step-back (the setting stepBackSkip; today none)",
      }),
    ),
  },
  [
    { name: "round", about: "another round" },
    { name: "finding-back", about: "a review finding came back after `findingBack` rounds on it" },
    { name: "check-failing", about: "a check still fails after `checkFailing` rounds on it" },
    { name: "budget", about: "`rounds` rounds without converging" },
  ],
);

export const landNode = decision(
  "land",
  LOOP_NODE.land,
  {
    title: "Land",
    summary: "Puts passed work that never opens a PR on its base; a change that doesn't apply goes back for a rebase round.",
    keywords: ["land", "merge", "rebase", "local"],
  },
  { rounds: "rebase rounds before it goes to the lead" },
  [
    { name: "landed", about: "it's on its base" },
    { name: "rebase-round", about: "it didn't apply: back to the worker to rebase" },
    { name: "stop", about: "it still didn't apply after `rounds` rounds, or failed otherwise: the lead's" },
  ],
);

export const prWatchNode: NodeType = {
  id: "core/pr-watch",
  version: 1,
  api: NODE_API,
  kind: "development",
  title: "Watch the PR",
  summary: "Waits for the PR to change: merged, closed, or new findings (checks, reviews, conflicts).",
  category: "development",
  keywords: ["development", "loop", "pr", "follow"],
  use: "Only in the development workflow.",
  examples: [{ about: "the PR's follower", node: { type: "core/pr-watch@1" } }],
  params: Type.Object({}, { additionalProperties: false }),
  outcomes: [
    { name: "merged", about: "it merged" },
    { name: "closed", about: "it closed without merging" },
    { name: "findings", about: "something needs doing" },
  ],
  effects: ["reads"],
  validate: (_n, c) => ONLY_HERE(c),
};

export const ticketReadyNode: NodeType = {
  id: "core/ticket-ready",
  version: 1,
  api: NODE_API,
  kind: "trigger",
  title: "A ticket is ready",
  summary: "Where the development loop starts: a ticket the conductor picks up. `lands` is whether its work lands locally.",
  category: "development",
  keywords: ["development", "ticket", "conductor"],
  use: "Only in the development workflow: the conductor starts the loop, never this node.",
  examples: [{ about: "the loop's start", node: { type: "core/ticket-ready@1" } }],
  params: Type.Object({}, { additionalProperties: false }),
  outputs: [
    { name: "ticket", type: "text", about: "the ticket's id" },
    { name: "lands", type: "bool", about: "whether its work lands locally rather than opening a PR" },
  ],
  outcomes: [{ name: "fired", about: "the conductor picked it up" }],
  effects: ["reads"],
  trigger: {},
  validate: (_n, c) => ONLY_HERE(c),
};

export const DEVELOPMENT_NODE_TYPES = [ticketReadyNode, checksNode, gateReviewNode, landNode, prWatchNode, stepBackNode];

const agent = (title: string, stage: string) => ({ type: "core/agent@1", params: { title, stage } });

/** The development loop as Radar's code runs it, with its limits at today's values. */
export const DEVELOPMENT_DOC: Doc = {
  radar: FORMAT,
  title: "The development loop",
  about:
    "How a ticket becomes landed or merged work: build, Radar's checks, the review gate, then landing or a PR's rounds. Radar's code runs it; this workflow runs beside it in shadow, and `radar flow shadow` shows where its params would have decided differently.",
  nodes: {
    ticket: { type: "core/ticket-ready@1" },
    build: {
      type: "core/loop@1",
      title: "Build until it passes review",
      params: { max: 10 },
      after: ["ticket.fired"],
      nodes: {
        work: agent("{run.title}", "build"),
        checks: { type: "core/checks@1", params: limits("checks"), after: ["work.done"] },
        review: { type: "core/gate-review@1", params: limits("gate"), after: ["checks.passed"] },
      },
      exits: {
        passed: ["review.pass"],
        "step-back": ["review.step-back"],
        again: ["checks.retry", "checks.move-up", "review.round"],
        dropped: ["work.cancelled", "work.timed-out"],
      },
    },
    deliver: {
      type: "core/switch@1",
      title: "Land it, or open a PR",
      params: { cases: [{ outcome: "local", when: "ticket.lands" }], otherwise: "pr" },
      after: ["build.passed"],
    },
    landing: {
      type: "core/loop@1",
      title: "Land, rebasing when it doesn't apply",
      params: { max: 3 },
      after: ["deliver.local"],
      nodes: {
        land: { type: "core/land@1", params: limits("land") },
        rebase: { ...agent("Rebase: {run.title}", "build"), after: ["land.rebase-round"] },
      },
      exits: {
        landed: ["land.landed"],
        failed: ["land.stop", "rebase.cancelled", "rebase.timed-out"],
        again: ["rebase.done"],
      },
    },
    pr: {
      type: "core/loop@1",
      title: "Follow the PR",
      params: { max: 20 },
      after: ["deliver.pr"],
      nodes: {
        watch: { type: "core/pr-watch@1" },
        decide: { type: "core/step-back@1", params: limits("step-back"), after: ["watch.findings"] },
        round: { ...agent("Round on {run.title}", "pr-round"), after: ["decide.round"] },
      },
      exits: {
        merged: ["watch.merged"],
        closed: ["watch.closed", "round.cancelled", "round.timed-out"],
        "step-back": ["decide.finding-back", "decide.check-failing", "decide.budget"],
        again: ["round.done"],
      },
    },
  },
  ends: {
    landed: ["landing.landed"],
    merged: ["pr.merged"],
    "stepped-back": ["build.step-back", "pr.step-back"],
    held: ["landing.failed", "landing.limit", "pr.limit", "build.limit"],
    dropped: ["build.dropped", "pr.closed"],
  },
};
