// The development loop's node types and the `development` workflow made of them (docs/plans/workflow-language.md,
// "The development loop as a workflow"). A development run is one ticket's loop: every development ticket gets one
// (src/flows/loop.ts), and its nodes act on that ticket through Radar's steps (src/conductor/steps.ts, src/prs/): no
// node starts a worker, reviews, pushes or lands any other way. The worker itself is the conductor's, as for every
// ticket: `core/work` waits for its hand-back. The nodes that read the change (checks, the review gate, delivering
// it) act inside that hand-back, while the worker still holds the checkout and its claim; the others act on the
// engine's passes.
//
// Each node's params are its limits, today's values by default; a param left unset follows the person's setting that
// mirrors it (gateScope, stepBackSkip, prOpen, prShepherdOn). Every decision a node makes is kept (`loop_decided`).

import { type TSchema, Type } from "typebox";
import { event } from "../../data/db.ts";
import { openStepBack } from "../../data/queries/prs.ts";
import * as prsTable from "../../data/tables/prs.ts";
import { renderTemplate } from "../../lib/expr.ts";
import type { Node } from "../../lib/workflow-doc.ts";
import { type Doc, FORMAT, walk } from "../../lib/workflow-doc.ts";
import { type CheckCtx, type Ended, type ExecCtx, NODE_API, type NodeType, type OutcomeSpec, type Started } from "../../nodes/types.ts";
import { findRepo, landedBy, landing, type Repo } from "../../pool/repos.ts";
import { loopPr, queueFollowerRound, roundCanQueue } from "../../prs/prs.ts";
import { prStatus } from "../../prs/row.ts";
import { stepBackNow } from "../../prs/stepback.ts";
import type { WorkerCtx } from "../../tasks/finish.ts";
import { type GraphAt, LOOP_DEFAULTS, type LoopAt, type LoopLimits, type LoopLimitsAt, type LoopPlace } from "../../tasks/loop.ts";
import { isGated, stageOf } from "../../tasks/stages.ts";
import { getTicket, runHeld, setStatus, type Ticket, wantWorker } from "../../tasks/tickets.ts";
import * as runs from "../data/wf-runs.ts";

/** The shipped development workflow's name: the one every ticket runs unless a rule chooses another. */
export const DEVELOPMENT = "development";

/** The steps the nodes act through (src/conductor/steps.ts), handed in by the flows module: they run in the
 *  conductor's layer, above this one. */
export type LoopKit = {
  checks: (c: WorkerCtx, p: LoopPlace, graph: (at: LoopAt) => GraphAt | undefined) => string;
  review: (c: WorkerCtx, p: LoopPlace, graph: (at: LoopAt) => GraphAt | undefined) => string;
  deliver: (
    c: WorkerCtx,
    p: LoopPlace,
    limits: Partial<LoopLimits<"deliver">>,
  ) => { delivered: string; lands?: { by: string; from: string } };
  land: (c: WorkerCtx, id: string, repo: Repo, from: string, graph?: GraphAt) => string;
};
let kit: LoopKit | null = null;
export const useLoopKit = (k: LoopKit) => {
  kit = k;
};
const steps = (): LoopKit => {
  if (!kit) throw new Error("the development loop's steps aren't loaded in this process");
  return kit;
};

const typeOf = (t: string) => t.replace(/@\d+$/, "");

/** Which node type stands for each of the loop's limits. */
export const LOOP_NODE: Record<LoopLimitsAt, string> = {
  checks: "core/checks",
  gate: "core/gate-review",
  "step-back": "core/step-back",
  land: "core/land",
  deliver: "core/open-pr",
  pr: "core/pr-watch",
};
export const TICKET_READY = "core/ticket-ready";
export const WORK = "core/work";

/** The ticket a loop node acts on: its `ticket` input, or the one its run started for (core/ticket-ready). */
export function ticketOf(x: ExecCtx): string | null {
  if (typeof x.inputs.ticket === "string" && x.inputs.ticket) return x.inputs.ticket;
  const run = runs.get(x.db, x.run.id);
  const trigger = run ? Object.entries(run.doc.nodes).find(([, n]) => typeOf(n.type) === TICKET_READY)?.[0] : undefined;
  const v = trigger ? x.lookup([trigger, "ticket"]) : null;
  return typeof v === "string" && v ? v : null;
}

/** Where the run decides `at`: this node when it stands for it, else the first node of the run's workflow that does,
 *  with the params written on it. Undefined: the workflow has none, and the code's limits decide. */
export function graphOf(x: ExecCtx, at: LoopLimitsAt): GraphAt | undefined {
  const base = { workflow: x.run.workflow, version: x.run.version, run: x.run.id };
  if (typeOf(x.node.type) === LOOP_NODE[at]) return { ...base, node: x.node.id, params: x.params };
  const run = runs.get(x.db, x.run.id);
  const n = run ? walk(run.doc.nodes).find((w) => typeOf(w.node.type) === LOOP_NODE[at]) : undefined;
  return n ? { ...base, node: n.id, params: (n.node.params ?? {}) as Record<string, unknown> } : undefined;
}

const TICKET_IN = [
  { name: "ticket", type: "text", about: "the ticket it acts on; without it, the one the run started for", required: false },
];

/** A workflow where a loop node can find its ticket: one that starts from core/ticket-ready, or a `ticket` input. */
function needsTicket(n: Node, c: CheckCtx) {
  const fromTrigger = walk(c.doc.nodes).some((w) => typeOf(w.node.type) === TICKET_READY);
  if (fromTrigger || n.inputs?.ticket !== undefined) return [];
  return [
    {
      code: "needs-ticket",
      message: "it acts on a ticket: start the workflow from core/ticket-ready (a development workflow), or give it a `ticket` input",
      level: "error" as const,
      fix: 'bind inputs.ticket to a node that hands one on (a core/agent\'s `ticket`), e.g. { "ticket": { "from": "build.ticket" } }',
    },
  ];
}

/** A node that reads the change acts inside the ticket's hand-back, which a core/work node takes: it needs one on its
 *  path in the same graph, and the run's own ticket. */
function needsWork(n: Node, c: CheckCtx) {
  const out = needsTicket(n, c);
  const scopes = [c.doc.nodes, ...walk(c.doc.nodes).flatMap((w) => (w.node.nodes ? [w.node.nodes] : []))];
  const mine = scopes.find((g) => Object.values(g).includes(n));
  const ok = (g: Record<string, Node>, at: Node, seen = new Set<Node>()): boolean => {
    for (const p of at.after ?? []) {
      const src = g[p.split(".")[0] as string];
      if (!src || seen.has(src)) continue;
      seen.add(src);
      if (typeOf(src.type) === WORK || ok(g, src, seen)) return true;
    }
    return false;
  };
  if (!mine || !ok(mine, n))
    out.push({
      code: "needs-work",
      message: "it acts on the change a worker just handed back: put a core/work node before it, in the same graph",
      level: "error" as const,
      fix: "after: the core/work node's done (or a node after it)",
    });
  return out;
}

const count = (about: string, minimum = 0) => Type.Optional(Type.Integer({ minimum, maximum: 50, description: about }));
const today = (at: LoopLimitsAt, k: string) => JSON.stringify((LOOP_DEFAULTS[at] as Record<string, unknown>)[k]);

/** Params from words (a count) or a schema, each saying its value today. */
function paramsOf(at: LoopLimitsAt, ps: Record<string, string | TSchema>) {
  return Type.Object(
    Object.fromEntries(Object.entries(ps).map(([k, v]) => [k, typeof v === "string" ? count(`${v} (today ${today(at, k)})`) : v])),
    { additionalProperties: false },
  );
}

/** The limits a node of `at` is shipped with: its counted ones at today's values. The rest stay unset, so they follow
 *  the person's settings (and the code's defaults) until an edit sets them. */
export const limits = (at: LoopLimitsAt): Record<string, number> =>
  Object.fromEntries(Object.entries(LOOP_DEFAULTS[at]).filter(([, v]) => typeof v === "number")) as Record<string, number>;

const ticketNow = (x: ExecCtx): Ticket | null => {
  const id = ticketOf(x);
  return id ? getTicket(x.db, id) : null;
};

/** The place a hand-back node may act on: this ticket's hand-back, taken by the chain's work node. */
function placeFor(x: ExecCtx): LoopPlace | null {
  const id = ticketOf(x);
  const p = x.place;
  return p && id && p.ticket === id && p.taken !== undefined ? p : null;
}

/** A node that acts inside the ticket's hand-back: at once when the engine runs inside it, else it waits for the next
 *  one. A hand-back of another claim than the one its chain took means that one was lost (its process died before
 *  this ran): `lost`, and the loop goes round again from the new one. */
function handBackNode(act: (x: ExecCtx, p: LoopPlace) => Ended): Pick<NodeType, "start" | "poll"> {
  const run = (x: ExecCtx, chain: number | null): Ended | Started | null => {
    const p = placeFor(x);
    const t = ticketNow(x);
    if (!t) return { outcome: "lost", error: "its ticket is gone" };
    if (p && chain !== null && p.epoch === chain) {
      if (!x.wc) throw new Error("the loop's steps run inside the conductor or a worker's hand-back");
      return act(x, p);
    }
    if (p) return { outcome: "lost", error: `the hand-back it was for ended before it ran; claim ${p.epoch} handed back since` };
    // A hand-back no work node took: this node was left running by a process that died inside it (a review cut off),
    // so no work node waits, and only this node's ending lets the loop go round to one that takes it.
    const fresh = x.place;
    if (fresh && fresh.ticket === t.id && fresh.taken === undefined && !fresh.spent)
      return { outcome: "lost", error: `the hand-back it was for never finished; claim ${fresh.epoch} handed back since` };
    if (t.status === "cancelled") return { outcome: "lost", error: "its ticket was cancelled" };
    return null;
  };
  return {
    start(x) {
      const chain = placeFor(x)?.epoch ?? null;
      return run(x, chain) ?? { job: { waiting: "hand-back", epoch: chain } };
    },
    poll(x, job) {
      return run(x, job.epoch === null || job.epoch === undefined ? null : Number(job.epoch));
    },
  };
}

const LOST: OutcomeSpec = {
  name: "lost",
  about: "the hand-back it acts on ended before it ran (its process died), or the ticket was cancelled: go round again",
};

const node = (o: Omit<NodeType, "version" | "api" | "category" | "kind"> & { kind?: string }): NodeType => ({
  version: 1,
  api: NODE_API,
  category: "development",
  kind: "development",
  ...o,
});

export const ticketReadyNode = node({
  id: TICKET_READY,
  kind: "trigger",
  title: "A ticket is ready",
  summary:
    "Where a development workflow starts: every development ticket (a build in a repo, or a PR's round) gets one run, when it's queued, hands back, or its followed PR needs a round.",
  keywords: ["development", "ticket", "conductor", "loop"],
  use: "As the trigger of a development workflow (the one a stream or repo runs its tickets' loop with). It never fires by itself: Radar starts its runs.",
  examples: [{ about: "the loop's start", node: { type: `${TICKET_READY}@1` } }],
  params: Type.Object({}, { additionalProperties: false }),
  outputs: [
    { name: "ticket", type: "text", about: "the ticket's id" },
    { name: "lands", type: "bool", about: "whether its work lands locally rather than opening a PR" },
    { name: "pr", type: "bool", about: "whether its PR is open already: the run follows it rather than building" },
  ],
  outcomes: [{ name: "fired", about: "Radar started the ticket's loop" }],
  effects: ["reads"],
  trigger: {},
});

export const workNode = node({
  id: WORK,
  title: "The ticket's work",
  summary:
    "One worker run of the run's ticket, started by the conductor as every ticket's is: waits for its hand-back. Ends `done` when the worker hands back code to check, `closed` when the ticket was closed without it, `cancelled` when it was cancelled.",
  keywords: ["development", "loop", "build", "round", "worker", "hand back"],
  use: "In a development workflow, before the nodes that read the change (core/checks, core/gate-review, core/open-pr): they act on the hand-back it takes.",
  avoid: "Filing new work: that's core/agent, which files a ticket of its own.",
  examples: [{ about: "the ticket's build", node: { type: `${WORK}@1`, title: "Build it" } }],
  params: Type.Object({}, { additionalProperties: false }),
  inputs: TICKET_IN,
  outputs: [
    { name: "epoch", type: "number", about: "the claim that handed back" },
    { name: "handoff", type: "text", about: "what the worker handed back" },
  ],
  outcomes: [
    { name: "done", about: "the worker handed its code back" },
    {
      name: "ended",
      about: "its run ended without a hand-back to read here: a PR round, which pushes its own work, handed back",
    },
    { name: "closed", about: "the ticket was closed (done) without its code coming back here: by the lead or the person" },
    { name: "cancelled", about: "the ticket was cancelled", error: true },
  ],
  effects: ["reads"],
  validate: (n, c) => needsTicket(n, c),
  start(x) {
    const t = ticketNow(x);
    const from = t ? { epoch: t.claim_epoch, running: Boolean(t.claimed_by) } : {};
    const ended = takeHandBack(x, from);
    if (ended) return ended;
    askWorker(x);
    return { job: { waiting: "hand-back", ...from } };
  },
  poll(x, job) {
    const ended = takeHandBack(x, { epoch: Number(job.epoch ?? 0), running: job.running === true });
    if (!ended) askWorker(x);
    return ended;
  },
});

/** The run holds its ticket with no worker on it: it asks the conductor for one, which claims it in its turn. */
function askWorker(x: ExecCtx): void {
  const id = ticketOf(x);
  const t = id ? getTicket(x.db, id) : null;
  if (t && runHeld(t) && !t.wants_worker)
    wantWorker(
      x.db,
      "radar",
      t.id,
      `${x.node.title ? renderTemplate(x.node.title, x.lookup).text : x.node.id} in ${x.run.workflow} (${x.run.id})`,
    );
}

/** The work the node waits for: a gated hand-back it takes, or, for a ticket whose stage isn't gated (a PR round), a
 *  run claimed since the node started (`from`) that has ended with nothing left to retry. */
function takeHandBack(x: ExecCtx, from: { epoch?: number; running?: boolean }): Ended | null {
  const id = ticketOf(x);
  const t = id ? getTicket(x.db, id) : null;
  if (!id || !t) return { outcome: "cancelled", error: "its ticket is gone" };
  const p = x.place;
  if (p && p.ticket === id && p.taken === undefined && !p.spent) {
    p.taken = x.node.exec;
    return { outcome: "done", outputs: { epoch: p.epoch, handoff: p.handoff }, handoff: p.handoff };
  }
  if (t.status === "cancelled") return { outcome: "cancelled", error: `${id} was cancelled` };
  const ran = t.claim_epoch > (from.epoch ?? t.claim_epoch) || (from.running === true && t.claim_epoch === from.epoch);
  const over = !t.claimed_by && !t.wants_worker && t.status !== "todo";
  if (!isGated(stageOf(t)) && ran && over) return { outcome: "ended", outputs: { epoch: t.claim_epoch, handoff: t.handoff ?? "" } };
  if (t.status === "done") return { outcome: "closed", outputs: { epoch: t.claim_epoch, handoff: t.handoff ?? "" } };
  return null;
}

export const checksNode = node({
  id: LOOP_NODE.checks,
  title: "Radar's checks",
  summary:
    "Radar's code checks on the change before any model reads it (the commits are on the branch, a planned change stays in its plan). A failure goes back to the worker, and work that moves up goes to a stronger model after `tries`.",
  keywords: ["development", "loop", "checks", "escalate", "move up"],
  use: "After core/work, before the review: it acts on the change just handed back.",
  examples: [{ about: "at today's limits", node: { type: `${LOOP_NODE.checks}@1`, params: limits("checks"), after: ["work.done"] } }],
  params: paramsOf("checks", {
    tries: "failures (checks and blocked reviews together) before work that moves up goes to a stronger model",
  }),
  inputs: TICKET_IN,
  outcomes: [
    { name: "passed", about: "the change passed" },
    { name: "retry", about: "it failed: back to the same worker" },
    { name: "move-up", about: "it failed `tries` times: back, on a stronger model when its work moves up" },
    LOST,
  ],
  effects: ["writes"],
  validate: needsWork,
  ...handBackNode((x, p) => ({ outcome: steps().checks(x.wc as WorkerCtx, p, (at) => graphOf(x, at)) })),
});

export const gateReviewNode = node({
  id: LOOP_NODE.gate,
  title: "Review gate",
  summary:
    "Reviewers read the change and a verifier checks each finding; blocking findings go back for a round, or step back once rounds don't converge. A pass hands the change on with the review's note.",
  keywords: ["development", "loop", "review", "gate", "findings", "verify"],
  use: "After core/checks passes (or core/work, to skip Radar's checks): it acts on the change just handed back.",
  examples: [{ about: "at today's limits", node: { type: `${LOOP_NODE.gate}@1`, params: limits("gate"), after: ["checks.passed"] } }],
  params: paramsOf("gate", {
    rounds: "blocked reviews before the next one steps back instead",
    reviewers: "how many models review, each blind to the other",
    reviewMinutes: "minutes one review may take",
    verifyMinutes: "minutes verifying one finding may take",
    scope: Type.Optional(
      Type.Union([Type.Literal("branch"), Type.Literal("since-last-pass")], {
        description:
          "what a review after the first reads: the whole change (branch), or only what changed since the last review, with its findings (since-last-pass); unset: the setting gateScope (today branch)",
      }),
    ),
    configurations: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        description:
          "only these of the reviewer role's configurations review, each a prefix of harness/connection/model@effort (claude/subscription/opus); unset: any switched on",
      }),
    ),
    blocks: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        description: `the kinds of confirmed finding that block (today ${today("gate", "blocks")}); the rest are advisory`,
      }),
    ),
    exclude: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        description: "path prefixes left out of the review, beside lockfiles, vendored and generated files (today none)",
      }),
    ),
  }),
  inputs: TICKET_IN,
  outcomes: [
    { name: "pass", about: "nothing blocking" },
    { name: "round", about: "blocking findings (or a secret in the change): back to the worker" },
    { name: "step-back", about: "blocked after `rounds` rounds, or a fixed finding came back: a read-only step-back decides" },
    { name: "unreviewed", about: "no reviewer could run, or the review failed: the ticket waits in review for the person" },
    LOST,
  ],
  effects: ["writes", "spends"],
  validate: needsWork,
  ...handBackNode((x, p) => ({ outcome: steps().review(x.wc as WorkerCtx, p, (at) => graphOf(x, at)) })),
});

export const openPrNode = node({
  id: LOOP_NODE.deliver,
  title: "Deliver: open the PR, or keep it to land",
  summary:
    "Pushes the change that passed review and opens its PR (or pushes a round to the PR it has); work that lands locally waits for landing instead. The repo's pre-push hook refusing the push goes back to the worker, `hookRetries` times.",
  keywords: ["development", "loop", "pr", "push", "open", "draft", "pre-push", "hook"],
  use: "After the review passes: it acts on the change just handed back.",
  examples: [{ about: "at today's limits", node: { type: `${LOOP_NODE.deliver}@1`, params: limits("deliver"), after: ["review.pass"] } }],
  params: paramsOf("deliver", {
    hookRetries: "rounds for the repo's pre-push hook refusing the push, before it goes to the person",
    hookRerun: "times the push runs the repo's pre-push hook again when it refuses, before a round (a flaky spec)",
    draft: Type.Optional(Type.Boolean({ description: "open the PR as a draft; unset: the setting prOpen (today ready)" })),
  }),
  inputs: TICKET_IN,
  outputs: [{ name: "lands", type: "text", about: "who lands work that lands locally: lead or person" }],
  outcomes: [
    { name: "opened", about: "its PR opened, or the round's push went to it; the ticket is done" },
    { name: "local", about: "it lands locally: it waits in review for landing" },
    { name: "none", about: "no PR is opened for it (prOpen off, or no git host): it waits in review" },
    { name: "hook", about: "the repo's pre-push hook refused the push: back to the worker" },
    { name: "failed", about: "the PR didn't open: it waits in review for the person" },
    LOST,
  ],
  effects: ["writes", "external"],
  validate: needsWork,
  ...handBackNode((x, p) => {
    const d = steps().deliver(x.wc as WorkerCtx, p, x.params as Partial<LoopLimits<"deliver">>);
    return { outcome: d.delivered, outputs: d.lands ? { lands: d.lands.by } : {} };
  }),
});

export const landNode = node({
  id: LOOP_NODE.land,
  title: "Land",
  summary:
    "Puts passed work that never opens a PR on its base: at once when the lead lands it (land_by), else when the person runs radar land. A change that doesn't apply goes back for a rebase round, `rounds` times.",
  keywords: ["development", "loop", "land", "merge", "rebase", "local"],
  use: "After core/open-pr's `local`.",
  examples: [{ about: "at today's limits", node: { type: `${LOOP_NODE.land}@1`, params: limits("land"), after: ["deliver.local"] } }],
  params: paramsOf("land", { rounds: "rebase rounds before it goes to the lead" }),
  inputs: TICKET_IN,
  outcomes: [
    { name: "landed", about: "it's on its base" },
    { name: "rebase-round", about: "it didn't apply, or the person sent it back: back to the worker" },
    { name: "stop", about: "it still didn't apply after `rounds` rounds, or failed otherwise: the lead lands it" },
    { name: "cancelled", about: "its ticket was cancelled", error: true },
  ],
  effects: ["writes", "external"],
  validate: needsTicket,
  start(x) {
    const t = ticketNow(x);
    const repo = t?.repo ? findRepo(x.db, t.repo) : null;
    if (!t || !repo) return { outcome: "cancelled", error: "its ticket or repo is gone" };
    if (landing(x.db, repo, t).land !== "local") return { outcome: "stop", error: `${t.id} doesn't land locally` };
    const by = t.assignee ? { by: "person", from: `assigned to ${t.assignee}` } : landedBy(x.db, repo, t);
    if (by.by === "lead" && (runHeld(t) || t.status === "review")) {
      if (!x.wc) throw new Error("landing runs inside the conductor or a worker's hand-back");
      return { outcome: steps().land(x.wc, t.id, repo, by.from, graphOf(x, "land")) };
    }
    // The person lands it: it waits for them in review.
    if (runHeld(t)) setStatus(x.db, "radar", t.id, "review", { reason: `waiting for ${by.from} to land it`, run: x.run.id });
    return waitLanded(x) ?? { job: { waiting: "landing" } };
  },
  poll: (x) => waitLanded(x),
});

/** Work the person lands (or the lead, by hand): landed once its ticket is done; sent back to the worker when it's
 *  queued again. */
function waitLanded(x: ExecCtx): Ended | null {
  const t = ticketNow(x);
  if (!t || t.status === "cancelled") return { outcome: "cancelled", error: "its ticket was cancelled" };
  if (t.status === "done") return { outcome: "landed" };
  if (t.status === "todo" || t.claimed_by) return { outcome: "rebase-round" };
  return null;
}

/** The PR the ticket's work opened (tied to it on the first read, so its rounds are the ticket's), or null. */
const prOf = (x: ExecCtx) => {
  const t = ticketNow(x);
  return t ? loopPr(x.db, t) : null;
};

/** A PR from the ticket's branch that another ticket works: that ticket's loop follows it, not this one. */
function followedElsewhere(x: ExecCtx, t: Ticket): string | null {
  if (!t.branch || !t.repo) return null;
  const row = prsTable.find(x.db, { head_ref: t.branch, repo: t.repo, kind: "ours" }, { order: [["updated_at", "desc"]] });
  return row?.ticket && row.ticket !== t.id ? `${row.key} is ${row.ticket}'s: its rounds and its follower run there` : null;
}

export const prWatchNode = node({
  id: LOOP_NODE.pr,
  title: "Watch the PR",
  summary:
    "Waits for the ticket's PR to change: merged, closed, or findings a round can work (checks, reviews, conflicts, as `on` says) while nothing works its branch. A round queued by hand that hands back goes on as `handed-back`.",
  keywords: ["development", "loop", "pr", "follow", "watch", "merge"],
  use: "Following a ticket's PR, in a development workflow or any other (with a `ticket` input).",
  examples: [{ about: "the PR's follower", node: { type: `${LOOP_NODE.pr}@1`, params: limits("pr") } }],
  params: paramsOf("pr", {
    escalateAfter: "rounds a finding survives before the lead decides it instead of another round",
    rerun: Type.Optional(
      Type.Union([Type.Literal("none"), Type.Literal("infra"), Type.Literal("all")], {
        description:
          "failing checks run again once on their commit before a round is spent on them: those the git host says failed on its runner before the code ran (infra, today), every one (all), or none",
      }),
    ),
    on: Type.Optional(
      Type.Array(Type.Union([Type.Literal("reviews"), Type.Literal("checks"), Type.Literal("conflicts"), Type.Literal("behind")]), {
        description: "the kinds of finding that start a round; unset: the PR's own list, or the setting prShepherdOn",
      }),
    ),
  }),
  inputs: TICKET_IN,
  outputs: [
    { name: "pr", type: "text", about: "the PR (owner/name#number)" },
    { name: "findings", type: "number", about: "what needs a round, at its latest read" },
  ],
  outcomes: [
    { name: "merged", about: "it merged" },
    { name: "closed", about: "it closed without merging, or its ticket was cancelled" },
    { name: "findings", about: "something a round can work" },
    { name: "handed-back", about: "a round queued by hand handed its code back: it goes through the checks" },
  ],
  effects: ["reads"],
  validate: needsTicket,
  start: (x) => watch(x) ?? { job: { waiting: "pr" } },
  poll: (x) => watch(x),
});

/** What the PR's latest read says, once the follower has decided on a full read since the ticket's last run ended:
 *  findings decided before a round ended are that round's, and a read that found nothing changed decides nothing. */
function watch(x: ExecCtx): Ended | null {
  const id = ticketOf(x);
  const t = id ? getTicket(x.db, id) : null;
  if (!t || t.status === "cancelled") return { outcome: "closed", error: "its ticket was cancelled" };
  const p = x.place;
  if (p && p.ticket === t.id && p.taken === undefined && !p.spent) return { outcome: "handed-back" };
  const row = prOf(x);
  if (!row) {
    const elsewhere = followedElsewhere(x, t);
    return elsewhere ? { outcome: "closed", error: elsewhere } : null;
  }
  const pr = { pr: row.key };
  if (row.state === "MERGED") return { outcome: "merged", outputs: { ...pr, findings: 0 } };
  if (row.state === "CLOSED") return { outcome: "closed", outputs: { ...pr, findings: 0 } };
  const s = prStatus(row);
  if (!row.shepherd || !s?.items.length || s.hold || (s.decidedAfter ?? 0) < t.claim_epoch || openStepBack(x.db, row.key)) return null;
  if (!roundCanQueue(x.db, row, s.snap) || t.wants_worker) return null;
  return { outcome: "findings", outputs: { ...pr, findings: s.items.length } };
}

export const stepBackNode = node({
  id: LOOP_NODE["step-back"],
  title: "Step back?",
  summary:
    "On the PR's findings: another round, or a read-only step-back filed because the rounds aren't converging (a finding back, a check still failing, or the round budget spent).",
  keywords: ["development", "loop", "step back", "converging", "rounds", "pr"],
  use: "After core/pr-watch's `findings`, before the round.",
  examples: [
    { about: "at today's limits", node: { type: `${LOOP_NODE["step-back"]}@1`, params: limits("step-back"), after: ["watch.findings"] } },
  ],
  params: paramsOf("step-back", {
    findingBack: "rounds on a review finding after which its coming back steps back",
    checkFailing: "rounds on a failing check after which it steps back",
    rounds: "rounds in all before it steps back",
    skip: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        description:
          "PR labels that hold it: while one is on, another round and never a step-back; unset: the setting stepBackSkip (today none)",
      }),
    ),
  }),
  inputs: TICKET_IN,
  outputs: [{ name: "stepback", type: "text", about: "the step-back's ticket, when it filed one" }],
  outcomes: [
    { name: "round", about: "another round" },
    { name: "finding-back", about: "a review finding came back after `findingBack` rounds on it" },
    { name: "check-failing", about: "a check still fails after `checkFailing` rounds on it" },
    { name: "budget", about: "`rounds` rounds without converging" },
  ],
  effects: ["writes"],
  validate: needsTicket,
  start(x) {
    const row = prOf(x);
    const s = row ? prStatus(row) : null;
    const repo = row?.repo ? findRepo(x.db, row.repo) : null;
    if (!row || !s || !repo) return { outcome: "round" };
    const skip = x.wc?.cfg.stepBackSkip ?? [];
    const r = stepBackNow(x.db, "radar", row, s.snap, s.items, repo, skip, graphOf(x, "step-back"));
    if (!r.ticket) return { outcome: "round" };
    prsTable.patch(x.db, row.key, { status: JSON.stringify({ ...s, waiting: `stepping back (${r.ticket})` }) });
    const why = r.chose === "open" || r.chose === "round" ? "budget" : r.chose;
    return { outcome: why, outputs: { stepback: r.ticket } };
  },
});

export const prRoundNode = node({
  id: "core/pr-round",
  title: "Queue a round on the PR",
  summary:
    "Queues a round of the ticket's own worker on the PR's findings at its latest read, as the PR's follower does: the brief lists them.",
  keywords: ["development", "loop", "pr", "round", "fix"],
  use: "After core/step-back's `round`, before the core/work that waits for the round.",
  examples: [{ about: "a round", node: { type: "core/pr-round@1", after: ["decide.round"] } }],
  params: Type.Object({}, { additionalProperties: false }),
  inputs: TICKET_IN,
  outcomes: [
    { name: "queued", about: "the round is queued (or one already was)" },
    { name: "nothing", about: "nothing is left for a round to work, or the PR closed" },
  ],
  effects: ["writes"],
  validate: needsTicket,
  start(x) {
    const row = prOf(x);
    const s = row ? prStatus(row) : null;
    const repo = row?.repo ? findRepo(x.db, row.repo) : null;
    if (row?.state !== "OPEN" || !s?.items.length || !repo) return { outcome: "nothing" };
    const t = queueFollowerRound(x.db, "radar", row, s.snap, s.items, repo);
    if (t) event(x.db, "radar", "flow_round", t.id, { run: x.run.id, node: x.node.id, pr: row.key });
    return { outcome: "queued" };
  },
});

const STATUSES = ["review", "done", "backlog", "cancelled"] as const;

export const ticketStatusNode = node({
  id: "core/ticket-status",
  title: "Set the ticket's status",
  summary:
    "Moves its run's ticket to review, done, the backlog or cancelled, with a reason: where the ticket goes is the run's to say. Never into todo or in_progress: Radar puts a ticket in a run's hands when the run starts it.",
  keywords: ["development", "ticket", "status", "review", "done", "backlog", "person"],
  use: "Where the workflow decides what happens to its ticket: over to the person (review) when the loop stops short, done when its work is in, the backlog while it waits on something. A ticket still in_progress when its run ends goes to review by itself, and the lead hears.",
  avoid: "Asking for another round or a worker: a core/work node does that.",
  examples: [
    {
      about: "over to the person when the loop can't go on",
      node: {
        type: "core/ticket-status@1",
        params: { status: "review", reason: "the loop stopped short of delivering it" },
        after: ["build.held"],
      },
    },
  ],
  params: Type.Object(
    {
      status: Type.Union(
        STATUSES.map((v) => Type.Literal(v)),
        { description: "where the ticket goes: review (to the person), done, backlog or cancelled" },
      ),
      reason: Type.String({ minLength: 1, description: "why, as the ticket's history shows it (a template)" }),
    },
    { additionalProperties: false },
  ),
  templates: ["reason"],
  inputs: TICKET_IN,
  outcomes: [
    { name: "set", about: "the ticket is in that status now" },
    { name: "refused", about: "the move isn't allowed (done before its work shipped, or a worker on it)", error: true },
  ],
  effects: ["writes"],
  validate: (n, c) => needsTicket(n, c),
  start(x) {
    const id = ticketOf(x);
    const p = x.params as { status: (typeof STATUSES)[number]; reason: string };
    if (!id) return { outcome: "refused", error: "it has no ticket" };
    try {
      setStatus(x.db, "radar", id, p.status, { reason: p.reason, run: x.run.id });
      return { outcome: "set" };
    } catch (e) {
      return { outcome: "refused", error: (e as Error).message };
    }
  },
});

export const DEVELOPMENT_NODE_TYPES = [
  ticketStatusNode,
  ticketReadyNode,
  workNode,
  checksNode,
  gateReviewNode,
  openPrNode,
  landNode,
  prWatchNode,
  stepBackNode,
  prRoundNode,
];

/** The steps from a hand-back to its change delivered, as a loop scope's graph: work, checks, review, deliver (ids
 *  prefixed, since a workflow's ids are unique across its scopes). */
const handBackGraph = (title: string, pre = "") => ({
  [`${pre}work`]: { type: `${WORK}@1`, title },
  [`${pre}checks`]: { type: `${LOOP_NODE.checks}@1`, params: limits("checks"), after: [`${pre}work.done`] },
  [`${pre}review`]: { type: `${LOOP_NODE.gate}@1`, params: limits("gate"), after: [`${pre}checks.passed`] },
  [pre ? "push" : "deliver"]: { type: `${LOOP_NODE.deliver}@1`, params: limits("deliver"), after: [`${pre}review.pass`] },
});

/** The development loop as Radar runs it, with its limits at today's values. */
export const DEVELOPMENT_DOC: Doc = {
  radar: FORMAT,
  title: "The development loop",
  about:
    "How a ticket becomes landed or merged work: its worker builds, Radar's checks and the review gate read each hand-back, then it lands locally or opens a PR, and the PR gets rounds until it merges. A step-back on the PR waits for its decision, then the PR is followed again. Every development ticket gets a run of it; change a node's params to change that limit for the next ticket, or its shape to change the loop.",
  nodes: {
    ticket: { type: `${TICKET_READY}@1` },
    start: {
      type: "core/switch@1",
      title: "Build it, or follow its PR",
      params: { cases: [{ outcome: "pr", when: "ticket.pr" }], otherwise: "build" },
      after: ["ticket.fired"],
    },
    build: {
      type: "core/loop@1",
      title: "Build until it's delivered",
      params: { max: 20 },
      after: ["start.build"],
      nodes: {
        ...handBackGraph("Build: {run.title}"),
        land: { type: `${LOOP_NODE.land}@1`, params: limits("land"), after: ["deliver.local"] },
      },
      exits: {
        pr: ["deliver.opened"],
        landed: ["land.landed"],
        "step-back": ["review.step-back"],
        held: ["review.unreviewed", "deliver.none", "deliver.failed", "land.stop"],
        closed: ["work.closed"],
        dropped: ["work.cancelled", "land.cancelled"],
        again: [
          "work.ended",
          "checks.retry",
          "checks.move-up",
          "checks.lost",
          "review.round",
          "review.lost",
          "deliver.hook",
          "deliver.lost",
          "land.rebase-round",
        ],
      },
    },
    pr: {
      type: "core/loop@1",
      title: "Follow the PR",
      params: { max: 20 },
      after: ["build.pr", "start.pr"],
      nodes: {
        watch: { type: `${LOOP_NODE.pr}@1`, params: limits("pr") },
        decide: { type: `${LOOP_NODE["step-back"]}@1`, params: limits("step-back"), after: ["watch.findings"] },
        round: { type: "core/pr-round@1", after: ["decide.round"] },
        fix: {
          type: "core/loop@1",
          title: "A round until it's pushed",
          params: { max: 10 },
          after: ["round.queued", "watch.handed-back"],
          nodes: handBackGraph("Round on {run.title}", "round-"),
          exits: {
            pushed: ["push.opened", "round-work.ended"],
            "step-back": ["round-review.step-back"],
            held: ["round-review.unreviewed", "push.none", "push.failed", "push.local"],
            closed: ["round-work.closed"],
            dropped: ["round-work.cancelled"],
            again: [
              "round-checks.retry",
              "round-checks.move-up",
              "round-checks.lost",
              "round-review.round",
              "round-review.lost",
              "push.hook",
              "push.lost",
            ],
          },
        },
      },
      exits: {
        merged: ["watch.merged"],
        closed: ["watch.closed", "fix.dropped"],
        held: ["fix.held", "fix.limit"],
        // A step-back filed: the watch waits while it's open, then follows the PR again from its decision.
        again: [
          "fix.pushed",
          "fix.closed",
          "round.nothing",
          "decide.finding-back",
          "decide.check-failing",
          "decide.budget",
          "fix.step-back",
        ],
      },
    },
    "to-person": {
      type: "core/ticket-status@1",
      title: "Over to the person",
      params: { status: "review", reason: "the development loop stopped short of delivering it: it's yours to look at" },
      after: ["build.held", "build.limit", "pr.held", "pr.limit"],
    },
  },
  ends: {
    landed: ["build.landed"],
    merged: ["pr.merged"],
    "stepped-back": ["build.step-back"],
    held: ["to-person.set", "to-person.refused"],
    closed: ["build.closed"],
    dropped: ["build.dropped", "pr.closed"],
  },
};
