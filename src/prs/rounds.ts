// What counts as a round on a PR. A round is a worker running the PR's ticket, not the follower queuing or refreshing
// one: on 2026-11-27 refreshes of rounds that never ran counted as rounds, and five PRs stepped back with no worker
// ever having touched them. So the follower only marks the findings it hands over as pending, and the round counts
// here, when the run ends (any hand-back or failure except the agent being down: a usage limit or a lost login).
import { type Actor, type Db, event } from "../data/db.ts";
import { lastRoundQueuedBy, roundsRun as roundsRunQuery } from "../data/queries/prs.ts";
import * as prItems from "../data/tables/pr-items.ts";
import * as prs from "../data/tables/prs.ts";

/** The PR whose own (shepherd) ticket this is. Review tickets aren't rounds. */
const prOf = (db: Db, ticket: string) => prs.keyOfOwnTicket(db, ticket);

/** Rounds a worker has run on a PR, all told. */
export const roundsRun = (db: Db, pr: string): number => roundsRunQuery(db, pr);

/** A worker's run of `ticket` ended: if it's a PR's ticket, that was a round on the PR's pending findings. */
export function roundRan(db: Db, actor: Actor, ticket: string, now: number): void {
  const pr = prOf(db, ticket);
  if (!pr) return;
  const items = prItems.pendingItems(db, pr);
  // A round the lead or the person queued by hand (`radar pr round`, its brief their scope) is their call, not the
  // follower trying again: it isn't counted toward stepping back, nor as a round on the findings (#101: three narrow
  // hand-queued rounds read as "3 rounds without converging", twice).
  const hand = Boolean(lastRoundQueuedBy(db, ticket));
  prItems.endRound(db, pr, now, !hand);
  event(db, actor, "pr_round", ticket, { pr, round: roundsRun(db, pr) + 1, items, ...(hand ? { hand: true } : {}) });
}
