// The path a ticket's development loop took, read back from its event log (`radar flow dry-run <name> --ticket <id>`):
// each of the loop's nodes, by type, with the outcomes it ended by in order, whoever ran the loop (the code or a run of
// a workflow). A dry run of a development workflow hands these out node by node, so it walks the path the ticket took
// if the workflow's shape and limits would have taken it, and says where it wouldn't.

import type { Db } from "../data/db.ts";
import { eventsOf } from "../data/queries/tickets.ts";
import * as prsTable from "../data/tables/prs.ts";
import { findRepo, landing } from "../pool/repos.ts";
import type { LoopAt } from "../tasks/loop.ts";
import { getTicket } from "../tasks/tickets.ts";
import { LOOP_NODE, WORK } from "./nodes/development.ts";

export type LoopPath = {
  ticket: string;
  /** The outcomes each node type ended by, in order; a decision with the facts it was made on, so a version's own
   *  limits decide it again. */
  steps: { type: string; outcome: string; at: number; decide?: Decided }[];
  /** What the ticket's trigger hands on. */
  trigger: { ticket: string; lands: boolean; pr: boolean };
  /** The end its loop reached, as far as the log says. */
  end: string | null;
};

type Ev = { kind: string; at: number; payload: Record<string, unknown> };

/** One of the loop's decisions as it was made: where, on what facts, with the limits the person's settings changed. */
export type Decided = { at: LoopAt; facts: Record<string, unknown>; set?: Record<string, unknown> };

/** The loop's path for `id` from its events: hand-backs, Radar's checks, reviews, delivery, landing, its PR's rounds,
 *  step-backs and merge. */
export function loopPath(db: Db, id: string): LoopPath | null {
  const t = getTicket(db, id);
  if (!t) return null;
  const repo = t.repo ? findRepo(db, t.repo) : null;
  const lands = repo ? landing(db, repo, t).land === "local" : false;
  const evs: Ev[] = eventsOf(db, id, 100_000)
    .reverse()
    .map((e) => ({ kind: e.kind, at: e.at, payload: JSON.parse(e.payload || "{}") as Record<string, unknown> }));
  const steps: LoopPath["steps"] = [];
  type Shadow = {
    at: LoopAt;
    chose?: string;
    graph?: string;
    runner?: string;
    facts?: Record<string, unknown>;
    set?: Record<string, unknown>;
  };
  // The decision kept for `at` nearest before event `until` within the hand-back that began at `i` (`loop_decided`, or an
  // older ticket's `loop_shadow`, which kept the code's answer and the graph's: `runner` says which acted).
  const shadowNear = (at: LoopAt, i: number, until: number): Shadow | undefined => {
    for (let j = Math.min(until, evs.length) - 1; j >= 0; j--) {
      const e = evs[j] as Ev;
      if ((e.kind === "loop_decided" || e.kind === "loop_shadow") && e.payload.at === at) return e.payload as Shadow;
      if (j < i && e.kind === "handback_pending") break;
    }
    return undefined;
  };
  const add = (type: string, outcome: string, at: number, s?: Shadow) =>
    steps.push({ type, outcome, at, ...(s?.facts ? { decide: { at: s.at, facts: s.facts, ...(s.set ? { set: s.set } : {}) } } : {}) });
  const chosen = (s: Shadow | undefined, or: string) => (s?.runner === "graph" ? s.graph : s?.chose) ?? or;
  let inPr = Boolean(prsTable.find(db, { ticket: id })) && !evs.some((e) => e.kind === "pr_created");
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i] as Ev;
    if (e.kind === "handback_pending") {
      add(WORK, "done", e.at);
      // What the code's steps did with this hand-back: the events up to the next one.
      const next = evs.findIndex((x, j) => j > i && x.kind === "handback_pending");
      const until = next < 0 ? evs.length : next;
      const span = evs.slice(i + 1, until);
      const failed = span.find((x) => x.kind === "check_failed");
      if (failed) {
        const sh = shadowNear("checks", i, until);
        add(LOOP_NODE.checks, chosen(sh, "retry"), failed.at, sh);
        continue;
      }
      const gate = span.find((x) => x.kind === "gate");
      if (!gate) continue;
      add(LOOP_NODE.checks, "passed", gate.at);
      const status = String(gate.payload.status);
      const review =
        status === "pass"
          ? "pass"
          : status === "blocked" || status === "secret"
            ? "round"
            : status === "stepback"
              ? "step-back"
              : "unreviewed";
      const gsh = review === "round" || review === "step-back" ? shadowNear("gate", i, until) : undefined;
      add(LOOP_NODE.gate, review, gate.at, gsh);
      if (review !== "pass") continue;
      const after = span.filter((x) => x.at >= gate.at);
      const hook = after.find((x) => x.kind === "push_hook_failed");
      const opened = after.find((x) => x.kind === "pr_created" || x.kind === "pr_pushed");
      const failedPr = after.find((x) => x.kind === "pr_create_failed");
      if (opened) {
        add(LOOP_NODE.deliver, "opened", opened.at);
        inPr = true;
      } else if (hook && t.status !== "review") add(LOOP_NODE.deliver, "hook", hook.at);
      else if (failedPr) add(LOOP_NODE.deliver, "failed", failedPr.at);
      else if (lands) {
        add(LOOP_NODE.deliver, "local", gate.at);
        const land = after.find((x) => x.kind === "landed" || x.kind === "land_conflict" || x.kind === "land_failed");
        const lsh = land && land.kind !== "landed" ? shadowNear("land", i, until) : undefined;
        if (land)
          add(LOOP_NODE.land, land.kind === "landed" ? "landed" : land.kind === "land_conflict" ? "rebase-round" : "stop", land.at, lsh);
      } else if (inPr) {
        add(LOOP_NODE.deliver, "opened", gate.at);
      } else add(LOOP_NODE.deliver, "none", gate.at);
      continue;
    }
    if (e.kind === "pr_round_queued" && inPr) {
      add(LOOP_NODE.pr, "findings", e.at);
      add(LOOP_NODE["step-back"], "round", e.at, shadowNear("step-back", i, i));
      add("core/pr-round", "queued", e.at);
    }
    if (e.kind === "pr_stepback" && inPr) {
      add(LOOP_NODE.pr, "findings", e.at);
      const sh = shadowNear("step-back", i, i);
      add(LOOP_NODE["step-back"], chosen(sh, "budget"), e.at, sh);
    }
  }
  const pr = prsTable.find(db, { ticket: id });
  const startsOnPr = Boolean(pr) && !evs.some((e) => e.kind === "pr_created");
  if (pr?.state === "MERGED") add(LOOP_NODE.pr, "merged", pr.updated_at);
  else if (pr?.state === "CLOSED") add(LOOP_NODE.pr, "closed", pr.updated_at);
  const last = steps.at(-1);
  const end = !last
    ? null
    : last.type === LOOP_NODE.land && last.outcome === "landed"
      ? "landed"
      : last.type === LOOP_NODE.pr && last.outcome === "merged"
        ? "merged"
        : last.outcome === "step-back" || ["finding-back", "check-failing", "budget"].includes(last.outcome)
          ? "stepped-back"
          : t.status === "cancelled"
            ? "dropped"
            : null;
  return { ticket: id, steps, trigger: { ticket: id, lands, pr: startsOnPr }, end };
}
