// Work types: the kinds of work Radar moves (a ticket, the pull request a ticket opened, and any a module adds), each
// with the states it can be in and how to read them. What may be said about a piece of work comes from here: a
// workflow's rule tests these states (src/workflows/), a flow's step leaves by one (src/flows/), and both check a state
// against its work type's list when they're saved, so a misspelt state is refused instead of never matching.
import type { Db } from "../data/db.ts";
import * as prsTable from "../data/tables/prs.ts";
import * as ticketsTable from "../data/tables/tickets.ts";
import { point } from "../lib/modules.ts";
import { stageWork } from "../tasks/stages.ts";
import { blockersOf } from "../tasks/tickets.ts";
import { prStates, prStatus } from "./prs.ts";

/** One state. `ends`: the work is over once it's in it (it never leaves on its own). */
export type WorkState = { id: string; about: string; ends?: true };

/** A kind of work: its states, and which of them hold now for the work a ticket is or opened (none: it doesn't apply
 *  to that ticket, as a PR doesn't to a ticket that opened none). `labels`: the labels that work carries where it
 *  lives (a PR's on the git host), which a rule's `labels` tests beside the ticket's own. */
export type WorkType = {
  id: string;
  title: string;
  about: string;
  states: WorkState[];
  read: (db: Db, ticket: string) => string[];
  labels?: (db: Db, ticket: string) => string[];
};

/** Work types a module adds. Its id and every state id must be new: one that repeats a core type's is ignored. */
export const WORK_TYPES = point<WorkType>("work-types");

const REVIEW_PENDING = ["already-done", "propose"];

export const TICKET_WORK: WorkType = {
  id: "ticket",
  title: "Ticket",
  about: "A piece of work a worker runs: its place in the queue and how its last run ended",
  states: [
    { id: "parked", about: "in the backlog: nothing starts it" },
    { id: "queued", about: "in todo with nothing blocking it" },
    { id: "blocked", about: "in todo, waiting on another ticket" },
    { id: "running", about: "a worker has it" },
    { id: "in-run", about: "in progress with no worker on it: its workflow's run has it (checking, reviewing, following its PR)" },
    { id: "handed-back", about: "in review: its worker handed back its work" },
    { id: "asked", about: "in review: its worker asked a question and waits for the answer" },
    { id: "proposal", about: "in review: its worker says it's already done or proposes another way, for the lead to decide" },
    { id: "done", about: "done (a ticket with a PR is done once the PR merges)", ends: true },
    { id: "cancelled", about: "cancelled", ends: true },
  ],
  read: (db, id) => {
    const t = ticketsTable.get(db, id);
    if (!t) return [];
    if (t.status === "backlog") return ["parked"];
    if (t.status === "todo") return [blockersOf(db, id).length ? "blocked" : "queued"];
    if (t.status === "in_progress") return [t.claimed_by ? "running" : t.wants_worker ? "queued" : "in-run"];
    if (t.status === "review")
      return [t.outcome === "asked" ? "asked" : REVIEW_PENDING.includes(t.outcome ?? "") ? "proposal" : "handed-back"];
    return [t.status];
  },
};

export const PR_WORK: WorkType = {
  id: "pr",
  title: "Pull request",
  about: "The pull request a ticket opened (or works on), as Radar last read it from the git host",
  states: [
    { id: "open", about: "open" },
    { id: "draft", about: "a draft" },
    { id: "conflict", about: "conflicts with its base" },
    { id: "behind", about: "behind a base it must be up to date with" },
    { id: "failing", about: "a check that holds up the merge fails (a required one, where the base requires some)" },
    { id: "failing-optional", about: "a check the base doesn't require fails" },
    { id: "checks-running", about: "a check is still running" },
    { id: "threads", about: "an unresolved review thread from someone with standing in the repo" },
    { id: "changes-requested", about: "a reviewer requested changes that aren't all addressed yet" },
    { id: "awaiting-rereview", about: "every change reviewers requested is addressed: waiting only on them to look again" },
    { id: "merge-queue", about: "in its base's merge queue" },
    { id: "dequeued", about: "the merge queue took it out (a merge-group check failed, or it didn't merge), and nothing was pushed since" },
    { id: "approved", about: "approved" },
    { id: "can-merge", about: "the git host would merge it now, open threads or not" },
    { id: "blocked", about: "approved and green, but the git host blocks it (a branch rule, a required check that never reported)" },
    { id: "ready", about: "can merge, with no open feedback: ready for the merge queue" },
    { id: "approved-blocked", about: "approved, but a required check fails, it conflicts, or a rule blocks it" },
    { id: "feedback", about: "changes requested, or an unresolved review thread" },
    { id: "needs-review", about: "green and mergeable, with nothing open and no approval yet" },
    { id: "settled", about: "nothing for a round to do: it waits on a person, the git host or the merge queue" },
    { id: "merged", about: "merged", ends: true },
    { id: "closed", about: "closed without merging", ends: true },
  ],
  read: (db, id) => {
    const row = prOfTicket(db, id);
    return row ? prStates(row) : [];
  },
  labels: (db, id) => {
    const row = prOfTicket(db, id);
    const s = row?.state === "OPEN" ? prStatus(row) : null;
    return (s?.snap as { labels?: string[] } | undefined)?.labels ?? [];
  },
};

/** The PR a ticket opened or works on: its open one, else its last, else one its `pr:<key>` label names. */
const prOfTicket = (db: Db, id: string) =>
  prsTable.find(db, { ticket: id, state: "OPEN" }) ?? prsTable.find(db, { ticket: id }) ?? prOfLabel(db, id);

/** A PR named by a ticket's `pr:<key>` label (a round on a PR Radar didn't open), when no PR row names the ticket. */
function prOfLabel(db: Db, id: string) {
  const key = ticketsTable
    .get(db, id)
    ?.labels.find((l) => l.startsWith("pr:"))
    ?.slice(3);
  return key ? prsTable.get(db, key) : undefined;
}

/** Every work type: the core's, then the modules' that don't repeat an id or a state already taken. */
export function allWorkTypes(): WorkType[] {
  const out = [TICKET_WORK, PR_WORK];
  const taken = new Set(out.flatMap((w) => [w.id, ...w.states.map((s) => `state:${s.id}`)]));
  for (const w of WORK_TYPES.list()) {
    const ids = [w.id, ...w.states.map((s) => `state:${s.id}`)];
    if (ids.some((i) => taken.has(i))) continue;
    for (const i of ids) taken.add(i);
    out.push(w);
  }
  return out;
}

export const workType = (id: string): WorkType | null => allWorkTypes().find((w) => w.id === id) ?? null;

/** The states a stage's work can be in: those of each work type it's about. */
export const stageStates = (stage: string): WorkState[] => stageWork(stage).flatMap((w) => workType(w)?.states ?? []);

/** The labels a ticket's work carries: the ticket's own, and each work type's (its PR's, a module's). */
export function labelsOf(db: Db, ticket: { id: string; labels: string[] }): string[] {
  return [...new Set([...ticket.labels, ...allWorkTypes().flatMap((w) => w.labels?.(db, ticket.id) ?? [])])];
}

/** The states that hold now for a ticket's work, over every work type (a ticket's own, its PR's, a module's). */
export const statesOf = (db: Db, ticket: string): string[] => allWorkTypes().flatMap((w) => w.read(db, ticket));
