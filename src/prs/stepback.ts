// Step back when it isn't converging (docs/ARCHITECTURE.md, "The development loop"): several review cycles of whack-a-mole mean the design needs
// another look, not another round. Instead of another round of the
// same, the follower files a read-only step-back ticket (role "stepback"): a fresh context reads the brief, the ledger
// and the attempts, and hands back one page (what was tried, why it isn't converging, alternatives, a
// recommendation) as a proposal the lead decides. Until it's decided, no more rounds go to the PR.
//
// Triggers, counted since the last step-back on the PR:
//   - a review finding comes back after a round on it (the same thread has a new comment, or the same reviewer
//     requests changes again);
//   - the same CI check is still failing after two rounds on it;
//   - the round budget is used up (3 rounds without converging).
// A round is a worker's run of the PR's ticket (src/prs/rounds.ts), never the follower queuing or refreshing one.
import { type Actor, type Db, event } from "../data/db.ts";
import { followerRoundsSince, openStepBack, stepBackSince } from "../data/queries/prs.ts";
import * as prItems from "../data/tables/pr-items.ts";
import type { PrSnap } from "../forge/forge.ts";
import type { Repo } from "../pool/repos.ts";
import { createTicket, getTicket } from "../tasks/tickets.ts";
import type { Item, PrRow } from "./prs.ts";

export const ROUND_BUDGET = 3;

/** Why this PR should step back now, or null. */
export function stepBackTrigger(db: Db, pr: string, items: Item[]): string | null {
  // Counted from the last step-back, or the decision on it, or its cancelling: once the lead has decided what to do
  // instead (or that no step-back is needed), the PR starts afresh rather than stepping back again at the next read.
  // A cancelled step-back was refiled within a minute on #101, on the same rounds.
  const since = stepBackSince(db, pr);
  // Only findings a worker has run a round on (rounds counts runs, not queuings), and not the item itself.
  const prior = (fp: string, key: string) => prItems.priorRounds(db, pr, fp, key, since);
  for (const i of items) {
    if (!i.fp) continue;
    if ((i.kind === "thread" || i.kind === "review") && prior(i.fp, i.key) >= 1)
      return `the same review finding came back after a round (${i.fp})`;
    if (i.kind === "check" && prior(i.fp, i.key) >= 2) return `${i.fp.slice("check:".length)} is still failing after two rounds on it`;
  }
  // Rounds the follower ran; a round queued by hand (`hand`) is the lead's or the person's own call.
  const rounds = followerRoundsSince(db, pr, since);
  if (rounds >= ROUND_BUDGET) return `${rounds} rounds without converging`;
  return null;
}

/** Files the step-back for a PR that isn't converging (once), and returns its ticket id; null when rounds may go on. */
export function stepBack(db: Db, actor: Actor, row: PrRow, snap: PrSnap, items: Item[], repo: Repo): string | null {
  const open = openStepBack(db, row.key);
  if (open) return open;
  const why = stepBackTrigger(db, row.key, items);
  if (!why) return null;
  const ledger = prItems.ledger(db, row.key);
  const ticket = row.ticket ? getTicket(db, row.ticket) : null;
  const t = createTicket(db, actor, {
    title: `Step back: ${row.key} isn't converging`.slice(0, 120),
    repo: repo.name,
    role: "stepback",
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
  return t.id;
}
