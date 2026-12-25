// Step back when a PR isn't converging (docs/ARCHITECTURE.md, "The development loop"): instead of another round, the
// follower files a read-only step-back ticket (stage stepback) that hands back one page (what was tried, why it isn't
// converging, alternatives, a recommendation) as a proposal the lead decides. Until then, no more rounds go to the PR.
//
// Triggers, counted since the last step-back on the PR:
//   - a review finding comes back after a round on it (the same thread has a new comment; each review that
//     requests changes is a finding of its own, so a reviewer's next one isn't the last coming back);
//   - the same CI check is still failing after two rounds on it, or the merge queue takes it out again for the same
//     reason and failing jobs after two;
//   - the round budget is used up (3 rounds without converging).
// A round is a worker's run of the PR's ticket (src/prs/rounds.ts), never the follower queuing or refreshing one.
import { type Actor, type Db, event } from "../data/db.ts";
import { followerRoundsSince, openStepBack, stepBackSince } from "../data/queries/prs.ts";
import * as prItems from "../data/tables/pr-items.ts";
import type { PrSnap } from "../forge/forge.ts";
import type { Repo } from "../pool/repos.ts";
import { decide, type GraphAt, LOOP_DEFAULTS } from "../tasks/loop.ts";
import { STAGE } from "../tasks/stages.ts";
import { createTicket, getTicket } from "../tasks/tickets.ts";
import type { Item } from "./findings.ts";
import type { PrRow } from "./row.ts";

const WORDS = ["no rounds", "one round", "two rounds", "three rounds", "four rounds", "five rounds"];
const roundsWords = (n: number) => WORDS[n] ?? `${n} rounds`;

export const ROUND_BUDGET = LOOP_DEFAULTS["step-back"].rounds;

/** Why this PR should step back now, or null. `ticket` is the PR's, for whoever observes the decision. `labels`: the PR's
 *  at this read; `skip`: the labels that hold it (stepBackSkip); `graph`: the workflow node that decides, with its
 *  params, when a workflow runs the ticket's loop. */
export function stepBackTrigger(
  db: Db,
  pr: string,
  items: Item[],
  ticket: string | null = null,
  o: { labels?: string[]; skip?: string[]; graph?: GraphAt } = {},
): string | null {
  return stepBackRule(db, pr, items, ticket, o).why;
}

/** What the step-back rule chose for the PR now (round, finding-back, check-failing or budget), and why it steps back
 *  (null for a round). */
function stepBackRule(
  db: Db,
  pr: string,
  items: Item[],
  ticket: string | null,
  o: { labels?: string[]; skip?: string[]; graph?: GraphAt },
): { chose: string; why: string | null } {
  // Counted from the last step-back, the decision on it, or its cancelling: after that the PR starts afresh.
  const since = stepBackSince(db, pr);
  // The merge queue's removals come back only after the PR went back in (a wait on the queue): rounds on them count
  // across those waits.
  const queueSince = stepBackSince(db, pr, { queue: false });
  // Only findings a worker has run a round on (rounds counts runs, not queuings), and not the item itself.
  const prior = (fp: string, key: string) => prItems.priorRounds(db, pr, fp, key, since);
  const p = { ...LOOP_DEFAULTS["step-back"], ...(o.graph?.params ?? {}) } as (typeof LOOP_DEFAULTS)["step-back"];
  let findingRounds = 0;
  let checkRounds = 0;
  // The first item that steps back, in the order read: its words are the step-back's why.
  let first: string | null = null;
  for (const i of items) {
    if (!i.fp) continue;
    const n = prior(i.fp, i.key);
    if (i.kind === "thread" || i.kind === "review") {
      findingRounds = Math.max(findingRounds, n);
      if (n >= p.findingBack) first ??= `the same review finding came back after a round (${i.fp})`;
    } else if (i.kind === "check") {
      checkRounds = Math.max(checkRounds, n);
      if (n >= p.checkFailing) first ??= `${i.fp.slice("check:".length)} is still failing after ${roundsWords(n)} on it`;
    } else if (i.kind === "queue") {
      const q = prItems.priorRounds(db, pr, i.fp, i.key, queueSince);
      checkRounds = Math.max(checkRounds, q);
      if (q >= p.checkFailing) first ??= `the merge queue took it out again after ${roundsWords(q)} on it (${i.fp})`;
    }
  }
  // Rounds the follower ran; a round queued by hand (`hand`) is the lead's or the person's own call.
  const rounds = followerRoundsSince(db, pr, since);
  const chose = decide(
    db,
    "step-back",
    ticket,
    { findingRounds, checkRounds, rounds, ...(o.labels?.length ? { labels: o.labels } : {}) },
    o.skip?.length ? { skip: o.skip } : {},
    o.graph,
  );
  if (chose === "round") return { chose, why: null };
  return { chose, why: chose === "budget" ? `${rounds} rounds without converging` : first };
}

/** Files the step-back for a PR that isn't converging (once), and returns its ticket id; null when rounds may go on. */
export function stepBack(
  db: Db,
  actor: Actor,
  row: PrRow,
  snap: PrSnap,
  items: Item[],
  repo: Repo,
  skip: string[] = [],
  graph?: GraphAt,
): string | null {
  return stepBackNow(db, actor, row, snap, items, repo, skip, graph).ticket;
}

/** As stepBack, with what the rule chose: `open` when a step-back on the PR is open already. */
export function stepBackNow(
  db: Db,
  actor: Actor,
  row: PrRow,
  snap: PrSnap,
  items: Item[],
  repo: Repo,
  skip: string[] = [],
  graph?: GraphAt,
): { ticket: string | null; chose: string } {
  const open = openStepBack(db, row.key);
  if (open) return { ticket: open, chose: "open" };
  const { chose, why } = stepBackRule(db, row.key, items, row.ticket, { labels: snap.labels ?? [], skip, ...(graph ? { graph } : {}) });
  if (!why) return { ticket: null, chose };
  const ledger = prItems.ledger(db, row.key);
  const ticket = row.ticket ? getTicket(db, row.ticket) : null;
  const t = createTicket(db, actor, {
    title: `Step back: ${row.key} isn't converging`.slice(0, 120),
    repo: repo.name,
    stage: STAGE.stepback,
    base: snap.headRef,
    priority: 1,
    labels: ["stepback", `pr:${row.key}`],
    status: "todo",
    brief: [
      `${snap.url} ("${snap.title}") isn't converging: ${why}. No more rounds go to it until this is decided.`,
      "",
      "What needs doing now (the latest read):",
      ...items.map((i) => `- [${i.key}] ${i.text}`),
      "",
      "The ledger (every finding handed to a round, how many rounds, what became of it):",
      ...ledger.map(
        (l) =>
          `- ${l.item}${l.fingerprint ? ` (${l.fingerprint})` : ""}: ${l.rounds} round(s)${l.disposition ? `, ${l.disposition}` : ""}${l.note ? `: ${l.note.slice(0, 160)}` : ""}`,
      ),
      "",
      ticket ? `The PR's ticket is ${ticket.id}. Its brief:\n${ticket.brief}\n\nIts latest handoff:\n${ticket.handoff || "(none)"}` : "",
      "",
      "`radar pr show` has the PR as Radar last read it.",
    ].join("\n"),
  });
  event(db, actor, "pr_stepback", row.ticket, { pr: row.key, why, ticket: t.id });
  return { ticket: t.id, chose };
}
