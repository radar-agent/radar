// Reduce and split (docs/plans/matching.md, "When nothing fits"): work no configuration Radar may use clears is never
// sent straight to a worker. While routing is on, the conductor asks this module before such a run starts
// (PREPARE_FIRST), and it decides from the ticket's profile why nothing fits:
//
//   - too difficult (above every configuration's cautious ceiling): reduce. Research what's open (when openness is
//     high), then a plan on the strongest configuration, both blocking the ticket; when the plan lands the ticket is
//     rescored and routed again. A plan with no acceptance test means it isn't specified yet: research again.
//   - too big (its difficulty within reach, its size past every horizon of the configurations that clear it): split.
//     A planning pass proposes chunks along low coupling; chunks with disjoint files run side by side, overlapping
//     ones in order; each is profiled on its own; the parent closes only after an integration check (its tests and a
//     fresh-eyes review of the parts together).
//   - both: reduce first, then split what the plan describes.
//
// The stop rules are code: depth (the person's limit, 1 to 3 levels of split), progress or stop (a plan that didn't
// lower difficulty, a chunk not smaller than its parent), escalate before going deeper (a chunk that fails twice moves
// to a stronger configuration, src/conductor/small.ts, and is never split again), one budget per tree (tickets filed,
// tokens spent), and beyond every model after reduce and split. A stop puts the ticket in the backlog and asks; it runs
// as it is only once the person or the lead chooses that (`runAnyway`). Discoveries go up: a chunk's `Found:` lines
// are noted on its parent and added to the briefs of its siblings that haven't started.
//
// Not a flow: a flow's steps and branches are fixed when it's saved, and a split's chunks, their order and the stop
// rules come from numbers only this module has. So the tree is tickets and blockers, read and moved on by the tree job.

import { type Static, Type } from "typebox";
import { type Db, event, tx } from "../data/db.ts";
import { latestPlan } from "../data/queries/conductor.ts";
import { ESCALATED } from "../harness/pick.ts";
import { readReply } from "../harness/reply.ts";
import { createAsk, getAsk, withdrawAsk } from "../inbox/asks.ts";
import { isPerson } from "../lib/actor.ts";
import { nowMs } from "../lib/time.ts";
import { filePlan } from "../tasks/plans.ts";
import { difficultyFacets } from "../tasks/rubric.ts";
import { STAGE } from "../tasks/stages.ts";
import { addNote, createTicket, getTicket, isLead, patchTicket, relate, setStatus, type Ticket } from "../tasks/tickets.ts";
import * as profiles from "./data/fit-profiles.ts";
import * as tree from "./data/fit-tree.ts";
import { claimsOf, eventsOf, prOf, tokensOf } from "./data/work.ts";
import { type FitLog, fitLogOf } from "./log.ts";
import { FitError, minutesText, parseFacets, parseMinutes, profileLine, rescoreFromPlan, score, sizeOf } from "./profile.ts";
import { type Limits, limits as limitsOf } from "./settings.ts";

/** Why nothing clears a ticket: its difficulty, its size, or both. */
export type Axis = "difficulty" | "size" | "both";
/** Which stop rule ended a tree's recursion. */
export type StopRule = "depth" | "progress" | "budget" | "escalated" | "beyond" | "untestable" | "unsplit" | "chunk" | "check";

/** Research and plan rounds a ticket gets before an untestable spec stops it. */
export const MAX_REDUCES = 2;
/** The openness (0 to 5) from which what's open is researched before it's planned. */
export const OPEN_RESEARCH = 3;
/** The stage of a split's integration check: a fresh-eyes read of the parts together, read-only. */
export const CHECK_STAGE = "integration-check";

/** A configuration's reach: its cautious ceiling and horizon (p20 of the difficulty and size it does 80% of the
 *  time), and its fit at the mean. */
export type Reach = { route: string; ceiling: number; horizon: number; fit: number };

/** Why none of `reach` clears work of this difficulty and size: above every ceiling, past every horizon of the ones
 *  whose ceiling it's under, or both. With neither past an 80% point (a high floor), the axis with less room on the
 *  likeliest. */
export function whyNoFit(reach: Reach[], work: { difficulty: number; size: number | null }): Axis {
  const hard = reach.every((r) => work.difficulty > r.ceiling);
  const pool = hard ? reach : reach.filter((r) => work.difficulty <= r.ceiling);
  const size = work.size;
  const big = size !== null && pool.length > 0 && pool.every((r) => size > r.horizon);
  if (hard && big) return "both";
  if (hard) return "difficulty";
  if (big) return "size";
  const best = [...reach].sort((a, b) => b.fit - a.fit)[0];
  if (!best || size === null) return "difficulty";
  return best.ceiling - work.difficulty <= best.horizon - size ? "difficulty" : "size";
}

/** What the stop rules read of a ticket nothing clears. */
export type TreeState = {
  axis: Axis;
  /** Levels of split above it. */
  depth: number;
  openness: number;
  /** Research and plan rounds fit filed for it. */
  reduces: number;
  /** The last plan fit filed for it, once it ended: whether its spec names a test, and whether its planner said it
   *  can't be specified (it handed back a proposal). */
  plan: { test: boolean; refused: boolean } | null;
  /** Its profile when fit last acted on it, and now. */
  before: { difficulty: number; size: number | null } | null;
  now: { difficulty: number; size: number | null };
  /** It moved to a stronger configuration after failing twice (src/conductor/small.ts). */
  escalated: boolean;
  /** What its tree has used of its one budget. */
  spent: { tickets: number; tokens: number };
  limits: Limits;
};

export type Step =
  | { act: "reduce"; research: boolean; why: string }
  | { act: "split"; why: string }
  | { act: "stop"; rule: StopRule; why: string };

/** The next step for a ticket nothing clears, by the stop rules. */
export function decide(s: TreeState): Step {
  const stop = (rule: StopRule, why: string): Step => ({ act: "stop", rule, why });
  if (s.escalated)
    return stop(
      "escalated",
      "it failed twice and moved to a stronger configuration, and nothing stronger clears it, so it isn't split again",
    );
  let next: Step;
  if (s.reduces > 0) {
    const untested = !s.plan?.test || s.plan.refused;
    if (untested && s.reduces >= MAX_REDUCES)
      return stop(
        "untestable",
        `its planner couldn't write an acceptance test after ${s.reduces} rounds of research and planning, so it isn't specified yet`,
      );
    if (untested)
      next = {
        act: "reduce",
        research: true,
        why: "its planner couldn't write an acceptance test, so it isn't specified yet: what's open is researched again, then planned again (not split)",
      };
    else if (s.before && s.now.difficulty >= s.before.difficulty)
      return stop("progress", `its plan didn't lower its difficulty (${s.before.difficulty} before, ${s.now.difficulty} now)`);
    else if (s.axis !== "size")
      return stop("beyond", `after research and a plan it's still above every configuration's ceiling (difficulty ${s.now.difficulty})`);
    else
      next = {
        act: "split",
        why: "its plan brought its difficulty within reach, and it's still past every horizon: the plan is split by size",
      };
  } else if (s.axis === "size")
    next = { act: "split", why: "its difficulty is within reach and its size is past every horizon of the configurations that clear it" };
  else
    next = {
      act: "reduce",
      research: s.openness >= OPEN_RESEARCH,
      why:
        s.axis === "both"
          ? "it's above every configuration's ceiling and past every horizon: decided first (research and a plan), then split what the plan describes"
          : "it's above every configuration's ceiling: what's open is decided first (research and a plan), not split, since splitting hard work gives hard pieces",
    };
  if (s.depth >= s.limits.depth)
    return stop("depth", `it's ${s.depth} level(s) of split down, the most allowed (radar fit limits: ${s.limits.depth})`);
  const filing = next.act === "reduce" && next.research ? 2 : 1;
  if (s.spent.tickets + filing > s.limits.tickets)
    return stop("budget", `its tree has filed ${s.spent.tickets} ticket(s) of its ${s.limits.tickets} (radar fit limits)`);
  if (s.spent.tokens >= s.limits.tokens)
    return stop("budget", `its tree has spent ${s.spent.tokens} tokens of its ${s.limits.tokens} (radar fit limits)`);
  return next;
}

const hasTest = (text: string) => /^\s*\**test:?\**:?\s*\S/im.test(text);
const usual = (id: string) => difficultyFacets().find((f) => f.id === id)?.usual ?? 0;

/** The node `t` is in its tree, inserted as a root when it's in none. */
function nodeOf(db: Db, t: Ticket): tree.NodeRow {
  const had = tree.get(db, t.id);
  if (had) return had;
  const now = nowMs();
  tree.insert(db, { ticket: t.id, root: t.id, depth: 0, part: "root", at: now, updated_at: now });
  return tree.get(db, t.id) as tree.NodeRow;
}

/** Files a helper in `parent`'s tree. */
function addHelper(db: Db, parent: tree.NodeRow, ticket: string, part: tree.Part, files: string[] = []) {
  const now = nowMs();
  tree.insert(db, {
    ticket,
    root: parent.root,
    parent: parent.ticket,
    depth: part === "chunk" ? parent.depth + 1 : parent.depth,
    part,
    files,
    at: now,
    updated_at: now,
  });
}

/** What a tree has used of its budget: tickets fit filed in it, and tokens every ticket in it spent. */
export function spentOf(db: Db, root: string): { tickets: number; tokens: number } {
  const nodes = tree.ofRoot(db, root);
  return {
    tickets: nodes.filter((n) => n.part !== "root").length,
    tokens: tokensOf(
      db,
      nodes.map((n) => n.ticket),
    ),
  };
}

/** The last plan fit filed for `t`, once it ended: whether it names a test, and whether its planner refused. */
function lastPlan(db: Db, ticket: string): TreeState["plan"] {
  const p = tree
    .childrenOf(db, ticket)
    .filter((n) => n.part === "plan")
    .at(-1);
  const pt = p ? getTicket(db, p.ticket) : null;
  if (!pt) return null;
  const refused = pt.outcome === "propose";
  if (!refused && pt.status !== "done") return null;
  return { test: !refused && hasTest(pt.handoff ?? ""), refused };
}

/** What fit's log says of the configurations it judged: each one's reach. */
const reachOf = (log: FitLog): Reach[] =>
  log.candidates.map((c) => ({
    route: c.route,
    ceiling: c.ceiling ?? Number.NEGATIVE_INFINITY,
    horizon: c.horizon ?? Number.NEGATIVE_INFINITY,
    fit: c.fit,
  }));

/** The state the stop rules read for `t`, from its routing decision's log and its tree. */
export function stateOf(db: Db, t: Ticket, log: FitLog): TreeState {
  const node = tree.get(db, t.id);
  const prof = profiles.latest(db, t.id);
  const now = { difficulty: prof?.difficulty ?? log.difficulty, size: prof?.size ?? log.size };
  return {
    axis: whyNoFit(reachOf(log), now),
    depth: node?.depth ?? 0,
    openness: prof?.facets.openness ?? usual("openness"),
    reduces: node?.reduces ?? 0,
    plan: lastPlan(db, t.id),
    before: node?.before ?? null,
    now,
    escalated: t.labels.includes(ESCALATED),
    spent: spentOf(db, node?.root ?? t.id),
    limits: limitsOf(db),
  };
}

/** What the person or lead reads about a ticket fit is working on: its profile and the reason nothing cleared it. */
function whyLine(log: FitLog, axis: Axis): string {
  const reach = reachOf(log);
  const top = (k: "ceiling" | "horizon") => Math.max(...reach.map((r) => r[k]));
  const what = {
    difficulty: `difficulty ${log.difficulty} is above every configuration's cautious ceiling (the highest, ${top("ceiling")})`,
    size: `size ${log.size} is past every horizon of the configurations that clear its difficulty (the longest, ${top("horizon")})`,
    both: `difficulty ${log.difficulty} is above every cautious ceiling (the highest, ${top("ceiling")}) and size ${log.size} past every horizon (the longest, ${top("horizon")})`,
  }[axis];
  return `nothing its role may use clears the ${log.floor} floor for its ${log.kind} work: ${what}`;
}

/** The fit module's PREPARE_FIRST: holds a ticket nothing clears and reduces, splits or stops it, while routing is on.
 *  In shadow it says what it would have done, once per ticket, and lets the run start as listed. A plan that landed
 *  for a profiled ticket is read first (rescored), and the ticket is routed again on the next tick. */
export function prepareByFit(db: Db, t: Ticket, choice: Parameters<typeof fitLogOf>[0] | null): string | null {
  const log = choice ? fitLogOf(choice) : null;
  if (!log) return null;
  const plan = latestPlan(db, `ticket:${t.id}`);
  const rescored = plan ? rescoreFromPlan(db, { plan: plan.id, ticket: t.id, handoff: plan.handoff ?? "" }) : false;
  if (rescored && log.mode === "on") return `its plan ${plan?.id} landed: rescored, and routed again on the next pass`;
  // Its split or check came back before the tree job read it: read it now, and route again once that's done.
  const node = tree.get(db, t.id);
  if (log.mode === "on" && node && (node.state === "splitting" || node.state === "split" || node.state === "checking")) {
    const did = advanceUnder(db, t.id);
    return did.length
      ? did.join("; ")
      : `waiting on its ${node.state === "splitting" ? "split" : node.state === "split" ? "chunks" : "integration check"}`;
  }
  if (!log.noFit) return null;
  const state = stateOf(db, t, log);
  const step = decide(state);
  if (log.mode === "shadow") {
    if (!eventsOf(db, t.id, ["fit_would"]).length)
      event(db, "radar", "fit_would", t.id, {
        act: step.act,
        ...(step.act === "stop" ? { rule: step.rule } : {}),
        axis: state.axis,
        why: step.why,
        difficulty: state.now.difficulty,
        size: state.now.size,
        ran: log.listed,
      });
    return null;
  }
  if (tree.get(db, t.id)?.state === "run") return null;
  return act(db, t, log, state, step);
}

function act(db: Db, t: Ticket, log: FitLog, s: TreeState, step: Step): string {
  if (step.act === "stop") return stopTree(db, t, step.rule, `${whyLine(log, s.axis)}; ${step.why}`, log.pick);
  return tx(db, () => {
    const node = nodeOf(db, t);
    const profile = profileLine({ kind: log.kind, difficulty: s.now.difficulty, size: s.now.size, minutes: null });
    if (step.act === "reduce") {
      const research = step.research ? fileResearch(db, t, node, log, s) : null;
      const plan = filePlan(db, t, {
        purpose: planPurpose(t, log, s),
        blockedBy: research ? [research] : [],
        extra: research
          ? `Read ${research}'s handoff first (radar show ${research}): it researched what was open. Your spec starts from it.`
          : undefined,
      });
      if (research) addHelper(db, node, research, "research");
      addHelper(db, node, plan, "plan");
      tree.patch(db, t.id, { state: "reducing", axis: s.axis, before: s.now, reduces: node.reduces + 1, updated_at: nowMs() });
      event(db, "radar", "fit_reduced", t.id, { axis: s.axis, research, plan, depth: node.depth, profile, why: step.why });
      return `reducing (${s.axis}): ${research ? `research ${research}, then ` : ""}a plan ${plan} block it; it's rescored and routed again once they land`;
    }
    const split = filePlan(db, t, {
      title: `Split: ${t.title}`,
      labels: ["split", `split:${t.id}`],
      purpose: splitPurpose(t, log, s),
      extra: splitShape(db, t, log),
    });
    addHelper(db, node, split, "split");
    tree.patch(db, t.id, { state: "splitting", axis: s.axis, before: s.now, updated_at: nowMs() });
    event(db, "radar", "fit_split", t.id, { axis: s.axis, split, depth: node.depth, profile, why: step.why });
    return `splitting (${s.axis}): ${split} proposes its chunks, which run in its place`;
  });
}

function fileResearch(db: Db, t: Ticket, node: tree.NodeRow, log: FitLog, s: TreeState): string {
  const plan = tree
    .childrenOf(db, t.id)
    .filter((n) => n.part === "plan")
    .at(-1);
  const planTicket = plan ? getTicket(db, plan.ticket) : null;
  const r = createTicket(db, "radar", {
    title: `Research: what's open in ${t.title}`.slice(0, 120),
    repo: null,
    stage: STAGE.research,
    priority: t.priority,
    stream: t.stream ?? null,
    labels: ["research", `fit-tree:${node.root}`],
    status: "todo",
    brief: [
      `Find out what's still open in ${t.id} ("${t.title}")${t.repo ? `, in the repo ${t.repo}` : ""}, before it's planned. ${whyLine(log, s.axis)}, and much of its difficulty is what's still to decide (openness ${s.openness} of 5).`,
      "Answer the questions its brief leaves open: what the change must do at its edges, which approach fits the code as it is, what it depends on. Every answer with its evidence (file:line, a source). Don't plan or change anything: a plan follows, starting from your handoff.",
      planTicket
        ? `Its last plan (${planTicket.id}) couldn't write an acceptance test. What it said:\n${(planTicket.handoff ?? "").trim().slice(0, 1500) || "(nothing)"}`
        : "",
      `Its brief:\n${t.brief || "(none)"}`,
      t.acceptance.length ? `Acceptance:\n${t.acceptance.map((x) => `- ${x.text}`).join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
  });
  return r.id;
}

const planPurpose = (t: Ticket, log: FitLog, s: TreeState) =>
  [
    `Plan ${t.id} ("${t.title}"): ${whyLine(log, s.axis)}. Its difficulty is mostly what's still to decide, so your spec decides it: make every judgement call now, so whoever carries it out only follows the spec.`,
    "The spec must name the acceptance test that proves the work done: a `Test:` line (the file, what it asserts, the command). If you can't write one, the work isn't specified yet: hand back with `--outcome propose` and say what's still open, and Radar researches it before it's planned again.",
  ].join(" ");

/** The largest size the configurations that clear a ticket's difficulty do 80% of the time, cautiously. */
function horizonOf(log: FitLog, difficulty: number): number | null {
  const clear = reachOf(log).filter((r) => difficulty <= r.ceiling);
  const pool = clear.length ? clear : reachOf(log);
  const h = Math.max(...pool.map((r) => r.horizon));
  return Number.isFinite(h) ? h : null;
}

const splitPurpose = (t: Ticket, log: FitLog, s: TreeState) => {
  const h = horizonOf(log, s.now.difficulty);
  return [
    `Split ${t.id} ("${t.title}") into chunks that each fit: ${whyLine(log, s.axis)}.`,
    h !== null
      ? `Keep each chunk under about ${minutesText(2 ** (h / 10))} of an expert's time (size ${Math.floor(h)}); its whole is size ${s.now.size}.`
      : "",
    "Cut along low coupling: parts that barely depend on each other, each with its own files and its own test. Chunks whose files are disjoint run side by side; a file named by two chunks puts them in order (the later waits for the earlier), so keep files disjoint wherever you can. Don't cut sequential work into pieces that each need the others: if it can't be split that way, hand back with `--outcome propose` and say why.",
  ]
    .filter(Boolean)
    .join(" ");
};

const splitShape = (db: Db, t: Ticket, log: FitLog) => {
  const plan = latestPlan(db, `ticket:${t.id}`);
  return [
    plan?.handoff?.trim() ? `Its plan (${plan.id}), which decided what was open: split what it describes.\n${plan.handoff.trim()}\n` : "",
    "End your handoff with one JSON block, the chunks in the order they should be done:",
    "```json",
    '{"chunks":[{"title":"…","files":["src/a.ts","test/a.test.ts"],"size":"45m","change":"what to change, specifically","test":"the test that proves it and the command","facets":"coupling=1,novelty=1"}]}',
    "```",
    `\`size\` is an expert's time for the chunk, less than the whole's; \`facets\` (optional) score the chunk as \`radar fit kinds\` describes, for ${log.kind} work.`,
  ]
    .filter(Boolean)
    .join("\n");
};

/** Ends a tree's recursion at `t`: it goes to the backlog, and the person (or the lead first, for a limit the lead can
 *  weigh) is asked to run it as it is or cancel it, with its profile and what was tried. */
export function stopTree(db: Db, t: Ticket, rule: StopRule, why: string, likeliest: string | null): string {
  return tx(db, () => {
    const node = nodeOf(db, t);
    const prof = profiles.latest(db, t.id);
    const tried = triedOf(db, t.id);
    const forWhom = rule === "depth" || rule === "budget" || rule === "progress" ? "lead" : "person";
    const ask = createAsk(db, "radar", {
      ticket: t.id,
      question: `${t.id} ("${t.title}") is beyond what Radar could reduce or split it into: run it as it is, or cancel it?`,
      why: [
        `Stopped (${rule}): ${why}.`,
        prof
          ? `Its profile: ${profileLine(prof)}; facets ${
              Object.entries(prof.facets)
                .map(([k, v]) => `${k}=${v}`)
                .join(", ") || "as usual"
            }.`
          : "",
        tried.length ? `What was tried:\n${tried.map((x) => `- ${x}`).join("\n")}` : "Nothing was tried yet.",
        `Running it as it is starts it on ${likeliest ?? "the likeliest configuration"}, which isn't likely to clear it. radar fit tree ${t.id} shows the whole tree.`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      options: [
        { choice: `Run it as it is${likeliest ? ` on ${likeliest}` : ""}`, risk: "below the floor: likely to fail or need rounds" },
        { choice: "Cancel it" },
      ],
      for: forWhom,
    });
    const fresh = getTicket(db, t.id) as Ticket;
    if (fresh.status === "todo") setStatus(db, "radar", t.id, "backlog", { reason: `waiting on ${ask.id}: ${rule}, ${why}`.slice(0, 500) });
    settleHelpers(db, "radar", t.id, "backlog", `${t.id} stopped (${rule}): waiting on ${ask.id}`);
    tree.patch(db, t.id, { state: "asked", ask: ask.id, updated_at: nowMs() });
    event(db, "radar", "fit_stopped", t.id, { rule, why, ask: ask.id, for: forWhom, depth: node.depth, root: node.root });
    return `stopped (${rule}): ${why}; asked the ${forWhom} in ${ask.id}`;
  });
}

/** Moves what fit filed under `ticket` and nobody has started: to backlog while a stop rule's question waits (so the
 *  tree spends nothing more), or cancelled once the ticket runs as it is or is cancelled. Running work hands back. */
function settleHelpers(db: Db, actor: string, ticket: string, to: "backlog" | "cancelled", reason: string): void {
  for (const h of tree.childrenOf(db, ticket)) {
    const ht = getTicket(db, h.ticket);
    const from = to === "backlog" ? ["todo"] : ["todo", "backlog", "review"];
    if (ht && from.includes(ht.status)) setStatus(db, actor, ht.id, to, { reason });
  }
}

/** What fit did for `ticket`, oldest first, in lines. */
export function triedOf(db: Db, ticket: string): string[] {
  return eventsOf(db, ticket, ["fit_reduced", "fit_split", "fit_chunks", "fit_checked", "fit_stopped"]).map((e) => {
    const p = e.p;
    if (e.kind === "fit_reduced") return `reduced (${p.axis}): ${p.research ? `research ${p.research}, ` : ""}plan ${p.plan}`;
    if (e.kind === "fit_split") return `split (${p.axis}) by ${p.split}`;
    if (e.kind === "fit_chunks")
      return `into ${(p.chunks as { id: string }[]).length} chunk(s): ${(p.chunks as { id: string }[]).map((c) => c.id).join(", ")}`;
    if (e.kind === "fit_checked") return `integration check ${p.check}: ${p.pass ? "passed" : "failed"}`;
    return `stopped (${p.rule}): ${p.why}`;
  });
}

/** The person or the lead chooses to run a ticket the stop rules ended as it is, on the likeliest configuration. */
export function runAnyway(db: Db, actor: string, ticket: string, why: string): Ticket {
  if (!isPerson(actor) && !isLead(actor))
    throw new FitError("only the person or your lead (today, Radar) chooses to run work the stop rules ended: say why in your handoff");
  const node = tree.get(db, ticket);
  if (node?.state !== "asked") throw new FitError(`${ticket} isn't waiting on a stop rule's question (radar fit tree ${ticket})`);
  if (!why.trim()) throw new FitError("say why it runs as it is (--why)");
  return tx(db, () => {
    const ask = node.ask ? getAsk(db, node.ask) : null;
    if (ask?.status === "open") withdrawAsk(db, actor, ask.id, `${actor} chose to run it as it is: ${why}`);
    tree.patch(db, ticket, { state: "run", updated_at: nowMs() });
    settleHelpers(db, actor, ticket, "cancelled", `${ticket} runs as it is: ${why}`);
    event(db, actor, "fit_run_anyway", ticket, { why, ask: node.ask });
    const t = getTicket(db, ticket) as Ticket;
    if (t.status === "backlog") setStatus(db, actor, ticket, "todo", { reason: `run as it is: ${why}` });
    return getTicket(db, ticket) as Ticket;
  });
}

// ------------------------------------------------------------------------------------------------- the tree job

const Chunks = Type.Object({
  chunks: Type.Array(
    Type.Object({
      title: Type.String({ minLength: 1 }),
      files: Type.Array(Type.String()),
      size: Type.String({ minLength: 1 }),
      change: Type.Optional(Type.String()),
      test: Type.Optional(Type.String()),
      facets: Type.Optional(Type.String()),
      lines: Type.Optional(Type.Number()),
    }),
  ),
});
type Chunk = Static<typeof Chunks>["chunks"][number];

/** Whether two chunks' files overlap: a file both name, or one under a folder (`dir/`) or glob (`dir/*.ts`) the other
 *  names. */
export function overlaps(a: string[], b: string[]): boolean {
  const stem = (f: string) => f.replace(/\*.*$/, "");
  const wide = (f: string) => f.endsWith("/") || f.includes("*");
  return a.some((x) => b.some((y) => x === y || (wide(x) && y.startsWith(stem(x))) || (wide(y) && x.startsWith(stem(y)))));
}

/** A handed-back helper's status and handoff, or null while its work isn't back. */
function back(db: Db, id: string): { t: Ticket; handoff: string } | null {
  const t = getTicket(db, id);
  if (!t) return null;
  if (t.status === "done" || (t.status === "review" && (t.handoff ?? "").trim())) return { t, handoff: t.handoff ?? "" };
  return null;
}

/** Closes a helper that's back in review: its handoff has been read. */
function closeRead(db: Db, t: Ticket, why: string) {
  if (t.status === "review") setStatus(db, "radar", t.id, "done", { reason: why });
}

/** One pass over every open tree: expands splits that landed into chunks, passes chunks' findings up, files the
 *  integration check once every chunk is done and reads its result, sets aside plans whose planner refused, and acts
 *  on stop rules' questions once answered. Returns what it did, in lines. */
export function advanceTrees(db: Db): string[] {
  return advance(db, tree.open(db));
}

/** advanceTrees for `ticket` and what fit filed for it. */
const advanceUnder = (db: Db, ticket: string): string[] =>
  advance(
    db,
    tree.open(db).filter((n) => n.ticket === ticket || n.parent === ticket),
  );

function advance(db: Db, nodes: tree.NodeRow[]): string[] {
  const did: string[] = [];
  for (const n of nodes) {
    try {
      const line =
        n.part === "split"
          ? expandSplit(db, n)
          : n.part === "plan"
            ? readPlan(db, n)
            : n.part === "check"
              ? readCheck(db, n)
              : n.state === "split"
                ? checkWhenDone(db, n)
                : n.state === "asked"
                  ? readAnswer(db, n)
                  : null;
      if (line) did.push(line);
      if (n.part === "chunk" && !n.found) {
        const f = passFound(db, n);
        if (f) did.push(f);
      }
    } catch (e) {
      did.push(`${n.ticket}: ${(e as Error).message}`);
    }
  }
  return did;
}

/** A plan fit filed that its planner refused (a proposal: it can't be specified as it is) is set aside, so the ticket
 *  it blocks routes again and researches again; one that landed is marked read. */
function readPlan(db: Db, n: tree.NodeRow): string | null {
  const t = getTicket(db, n.ticket);
  if (!t) return null;
  if (t.outcome === "propose" && t.status !== "done" && t.status !== "cancelled" && t.status !== "in_progress") {
    setStatus(db, "radar", t.id, "cancelled", { reason: "its planner couldn't specify the work: Radar researches it again" });
    tree.patch(db, n.ticket, { state: "read", updated_at: nowMs() });
    return `${t.id}: its planner couldn't specify ${n.parent}; set aside to research again`;
  }
  if (t.status === "done" || t.status === "cancelled") tree.patch(db, n.ticket, { state: "read", updated_at: nowMs() });
  return null;
}

function expandSplit(db: Db, n: tree.NodeRow): string | null {
  const s = getTicket(db, n.ticket);
  const parent = n.parent ? getTicket(db, n.parent) : null;
  if (!s || !parent) return null;
  const done = (why: string, rule: StopRule) => {
    tree.patch(db, n.ticket, { state: "read", updated_at: nowMs() });
    if (s.status === "review") closeRead(db, s, "read by Radar");
    return stopTree(db, parent, rule, why, null);
  };
  if (s.status === "cancelled") return done(`its split ${s.id} was cancelled`, "unsplit");
  if (s.outcome === "propose" && s.status !== "in_progress")
    return done(
      `its split ${s.id} says it can't be split along low coupling: ${(s.handoff ?? "").trim().split("\n")[0]?.slice(0, 300)}`,
      "unsplit",
    );
  const got = back(db, n.ticket);
  if (!got) return null;
  const r = readReply(Chunks, { text: got.handoff });
  if (!r.ok) return done(`its split ${s.id} gave no chunks Radar could read (${r.error})`, "unsplit");
  const chunks = r.value.chunks;
  if (chunks.length < 2) return done(`its split ${s.id} gave ${chunks.length} chunk(s): it doesn't split along low coupling`, "unsplit");
  const prof = profiles.latest(db, parent.id);
  if (!prof) return done(`${parent.id} has no profile to split by`, "unsplit");
  let sized: { c: Chunk; minutes: number; size: number; facets: Record<string, number> }[];
  try {
    sized = chunks.map((c) => {
      const minutes = parseMinutes(c.size);
      const facets = {
        ...prof.facets,
        openness: 0,
        ...(c.test?.trim() ? { checkability: 4 } : {}),
        ...(c.facets ? parseFacets(c.facets) : {}),
      };
      return { c, minutes, size: sizeOf(minutes), facets };
    });
  } catch (e) {
    return done(`its split ${s.id} gave a chunk Radar couldn't score (${(e as Error).message})`, "unsplit");
  }
  const notSmaller = prof.size === null ? [] : sized.filter((x) => x.size >= (prof.size as number));
  if (notSmaller.length)
    return done(
      `its split ${s.id} gave chunk(s) no smaller than the whole (size ${prof.size}): ${notSmaller.map((x) => `"${x.c.title}" at ${x.size}`).join(", ")}`,
      "progress",
    );
  const node = tree.get(db, parent.id) as tree.NodeRow;
  return tx(db, () => {
    const ids: string[] = [];
    const filed: { id: string; files: string[]; size: number; after: string[] }[] = [];
    for (const [i, x] of sized.entries()) {
      const after = sized
        .slice(0, i)
        .map((y, j) => ({ y, id: ids[j] as string }))
        .filter(({ y }) => overlaps(y.c.files, x.c.files))
        .map(({ id }) => id);
      const others = sized.filter((y) => y !== x).map((y) => `- ${y.c.title}${y.c.files.length ? ` (${y.c.files.join(", ")})` : ""}`);
      const chunk = createTicket(db, "radar", {
        title: `${parent.title}: ${x.c.title}`.slice(0, 120),
        repo: parent.repo,
        base: parent.base ?? undefined,
        stream: parent.stream ?? null,
        priority: parent.priority,
        parent: parent.id,
        blockedBy: after,
        labels: ["chunk", `fit-tree:${node.root}`],
        status: "todo",
        acceptance: x.c.test?.trim() ? [x.c.test.trim()] : [],
        brief: [
          `Part ${i + 1} of ${sized.length} of ${parent.id} ("${parent.title}"), split by size so each part fits a configuration Radar may use. Do only this part: the others are tickets of their own.`,
          x.c.change?.trim() ?? "",
          [
            x.c.files.length ? `Files: ${x.c.files.join(", ")}` : "",
            x.c.lines ? `Lines: ${Math.round(x.c.lines)}` : "",
            x.c.test?.trim() ? `Test: ${x.c.test.trim()}` : "",
            `Out of scope: the other parts.\n${others.join("\n")}`,
          ]
            .filter(Boolean)
            .join("\n"),
          "If you find something another part needs to know (a name, a contract, a constraint you hit), add a line to your handoff: `Found: <what>`. Radar notes it on the whole and passes it to the parts that haven't started.",
          `The whole work's brief (${parent.id}):\n${parent.brief || "(none)"}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      });
      relate(db, "radar", chunk.id, parent.id, "blocks");
      score(
        db,
        "radar",
        chunk.id,
        { kind: prof.kind, facets: x.facets, minutes: x.minutes },
        { source: `split:${s.id}`, why: `a chunk of ${parent.id}` },
      );
      addHelper(db, node, chunk.id, "chunk", x.c.files);
      ids.push(chunk.id);
      filed.push({ id: chunk.id, files: x.c.files, size: x.size, after });
    }
    tree.patch(db, n.ticket, { state: "read", updated_at: nowMs() });
    closeRead(db, s, "its chunks are filed");
    tree.patch(db, parent.id, { state: "split", updated_at: nowMs() });
    event(db, "radar", "fit_chunks", parent.id, { split: s.id, chunks: filed });
    const side = filed.filter((f) => !f.after.length).length;
    return `${parent.id}: split into ${filed.length} chunk(s), ${side} starting side by side`;
  });
}

/** Once every chunk of a split ticket is done, its integration check; a chunk cancelled stops the tree. */
function checkWhenDone(db: Db, n: tree.NodeRow): string | null {
  const parent = getTicket(db, n.ticket);
  if (!parent) return null;
  const chunks = tree.childrenOf(db, n.ticket).filter((c) => c.part === "chunk");
  const ts = chunks.map((c) => getTicket(db, c.ticket)).filter((t): t is Ticket => Boolean(t));
  const cancelled = ts.find((t) => t.status === "cancelled");
  if (cancelled) return stopTree(db, parent, "chunk", `its chunk ${cancelled.id} ("${cancelled.title}") was cancelled`, null);
  if (!ts.length || ts.some((t) => t.status !== "done")) return null;
  return tx(db, () => {
    const parts = ts.map((t) => {
      const pr = prOf(db, t.id);
      const files = chunks.find((c) => c.ticket === t.id)?.files ?? [];
      return `- ${t.id} ${t.title}${files.length ? `: ${files.join(", ")}` : ""}${t.branch ? ` (branch ${t.branch}${pr ? `, ${pr.url}` : ""})` : ""}`;
    });
    const check = createTicket(db, "radar", {
      title: `Check: ${parent.title}`.slice(0, 120),
      repo: parent.repo,
      base: parent.base ?? undefined,
      stage: CHECK_STAGE,
      stream: parent.stream ?? null,
      priority: parent.priority,
      labels: ["integration-check", `fit-tree:${n.root}`],
      status: "todo",
      brief: [
        `Check that the parts of ${parent.id} ("${parent.title}") work together, with fresh eyes: you didn't make them and haven't seen how they were made. Each part was reviewed alone; your job is what no single part's review could see.`,
        `The parts:\n${parts.join("\n")}`,
        `1. Run ${parent.id}'s tests on the combined work (every part is on ${parent.base ?? "the base branch"} once landed): its acceptance, and each part's test.`,
        "2. Read the combined change across the parts' commits: names that don't match, a contract one part changed that another relies on, a gap between them, behaviour the whole brief asks for that no part did.",
        "Change nothing. End your handoff with `Result: pass`, or `Result: fail` and what's wrong (file:line).",
        `The whole work's brief:\n${parent.brief || "(none)"}`,
        parent.acceptance.length ? `Acceptance:\n${parent.acceptance.map((x) => `- ${x.text}`).join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    });
    relate(db, "radar", check.id, parent.id, "blocks");
    addHelper(db, n, check.id, "check");
    tree.patch(db, n.ticket, { state: "checking", updated_at: nowMs() });
    event(db, "radar", "fit_checking", parent.id, { check: check.id, chunks: ts.map((t) => t.id) });
    return `${parent.id}: every chunk done; integration check ${check.id}`;
  });
}

/** A split ticket's integration check, once back: a pass closes the ticket done; anything else stops its tree. */
function readCheck(db: Db, n: tree.NodeRow): string | null {
  const got = back(db, n.ticket);
  const parent = n.parent ? getTicket(db, n.parent) : null;
  if (!parent) return null;
  const c = getTicket(db, n.ticket);
  if (c?.status === "cancelled") {
    tree.patch(db, n.ticket, { state: "read", updated_at: nowMs() });
    return stopTree(db, parent, "check", `its integration check ${c.id} was cancelled`, null);
  }
  if (!got) return null;
  const result = /^\s*\**result:?\**:?\s*(pass|fail)/im.exec(got.handoff)?.[1]?.toLowerCase() ?? null;
  return tx(db, () => {
    tree.patch(db, n.ticket, { state: "read", updated_at: nowMs() });
    closeRead(db, got.t, "read by Radar");
    event(db, "radar", "fit_checked", parent.id, { check: n.ticket, pass: result === "pass" });
    if (result !== "pass")
      return stopTree(
        db,
        parent,
        "check",
        `its integration check ${n.ticket} ${result === "fail" ? "failed" : "didn't say it passed"}: ${got.handoff.trim().slice(0, 600)}`,
        null,
      );
    // Its chunks carry its work: commits an attempt made on its own branch before the split never ship.
    setStatus(db, "radar", parent.id, "done", {
      reason: `its chunks are done and its integration check ${n.ticket} passed`,
      unshipped: `its chunks carry its work (${tree
        .childrenOf(db, parent.id)
        .filter((c) => c.part === "chunk")
        .map((c) => c.ticket)
        .join(", ")})`,
    });
    tree.patch(db, parent.id, { state: "done", updated_at: nowMs() });
    return `${parent.id}: integration check ${n.ticket} passed; done`;
  });
}

/** A chunk handed back with `Found:` lines: noted on its parent and added to the briefs of its siblings that haven't
 *  started. Read once, when it's back. */
function passFound(db: Db, n: tree.NodeRow): string | null {
  const t = getTicket(db, n.ticket);
  if (!t || !["review", "done", "cancelled"].includes(t.status)) return null;
  const found = [...(t.handoff ?? "").matchAll(/^\s*[-*]?\s*\**found:?\**:?\s*(.+)$/gim)].map((m) => (m[1] ?? "").trim()).filter(Boolean);
  return tx(db, () => {
    tree.patch(db, n.ticket, { found: 1, updated_at: nowMs() });
    if (!found.length || !n.parent) return null;
    addNote(db, "radar", n.parent, `Found by ${n.ticket} (a chunk):\n${found.map((f) => `- ${f}`).join("\n")}`);
    const told: string[] = [];
    for (const s of tree.childrenOf(db, n.parent).filter((c) => c.part === "chunk" && c.ticket !== n.ticket)) {
      const st = getTicket(db, s.ticket);
      if (st?.status !== "todo" || claimsOf(db, st.id) > 0) continue;
      patchTicket(db, "radar", st.id, {
        brief: `${st.brief}\n\n## Found by ${n.ticket}, another part of the same work\n${found.map((f) => `- ${f}`).join("\n")}`,
      });
      told.push(st.id);
    }
    event(db, "radar", "fit_found", n.parent, { chunk: n.ticket, found, told });
    return `${n.ticket} found ${found.length} thing(s); passed to ${told.length ? told.join(", ") : "no sibling not yet started"}`;
  });
}

/** A stop rule's question, once answered: run it as it is (the first option) or cancel it (the second); an answer in
 *  words is the lead's to act on (radar fit run, or cancel). */
function readAnswer(db: Db, n: tree.NodeRow): string | null {
  const ask = n.ask ? getAsk(db, n.ask) : null;
  if (!ask || ask.status === "open") return null;
  if (ask.status !== "answered" || ask.choice === null) {
    tree.patch(db, n.ticket, { ask: null, updated_at: nowMs() });
    return null;
  }
  if (ask.choice === 0) {
    runAnyway(db, ask.answered_by ?? "human:unknown", n.ticket, `answered ${ask.id}: ${ask.answer ?? "run it"}`);
    return `${n.ticket}: runs as it is, as ${ask.answered_by} chose`;
  }
  return tx(db, () => {
    const t = getTicket(db, n.ticket);
    const by = ask.answered_by ?? "radar";
    const reason = `answered ${ask.id}: ${ask.answer ?? "cancel it"}`;
    if (t && t.status !== "done" && t.status !== "cancelled" && t.status !== "in_progress")
      setStatus(db, by, t.id, "cancelled", { reason });
    // The work it was split or reduced into goes with it, except what's running (its worker hands it back).
    settleHelpers(db, by, n.ticket, "cancelled", `${n.ticket} was cancelled (${reason})`);
    tree.patch(db, n.ticket, { state: "cancelled", updated_at: nowMs() });
    return `${n.ticket}: cancelled, as ${ask.answered_by} chose`;
  });
}

/** The fit module's MOVE_UP: a chunk is spec'd to run on what clears it, so failing twice there moves it to a stronger
 *  configuration rather than splitting it again. */
export const chunkMovesUp = (db: Db, ticket: string): boolean => tree.get(db, ticket)?.part === "chunk";
