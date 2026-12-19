// What counts as a round on a PR: a worker running the PR's ticket, not the follower queuing or refreshing one. The
// follower marks the findings it hands over as pending, and the round counts here, when the run ends (any hand-back or
// failure except the agent being down). A round is also when the PR's round guidance is used (src/prs/guidance.ts).
import { type Actor, type Db, event } from "../data/db.ts";
import { lastRoundQueuedBy, roundsRun as roundsRunQuery } from "../data/queries/prs.ts";
import { pushedTo } from "../data/queries/tasks.ts";
import * as prItems from "../data/tables/pr-items.ts";
import * as prs from "../data/tables/prs.ts";
import * as workers from "../data/tables/workers.ts";
import { isScriptRoute } from "../harness/routes.ts";
import { pendingGuidance, useGuidance } from "./guidance.ts";

/** The PR whose own (shepherd) ticket this is. Review tickets aren't rounds. */
const prOf = (db: Db, ticket: string) => prs.keyOfOwnTicket(db, ticket);

/** Rounds a worker has run on a PR, all told. */
export const roundsRun = (db: Db, pr: string): number => roundsRunQuery(db, pr);

/** A worker's run of `ticket` (claim `epoch`) ended: if it's a PR's ticket, that was a round on the PR's pending
 *  findings. A model's run that handed its work on (`handedOver`: to review or done, not back to the queue) used the
 *  PR's round guidance; one that failed or went back to the queue leaves it for the next. A script role's run leaves the
 *  guidance waiting; when the PR is open, returns why the round goes back on the queue at once, for the next role in
 *  line (a script doesn't run again until the work moves: src/tasks/stage-roles.ts scriptSpent). */
export function roundRan(
  db: Db,
  actor: Actor,
  ticket: string,
  now: number,
  o: { epoch?: number; failed?: boolean; handedOver?: boolean } = {},
): string | null {
  const pr = prOf(db, ticket);
  if (!pr) return null;
  const items = prItems.pendingItems(db, pr);
  // A round the lead or the person queued by hand (`radar pr round`) is their call: it counts neither toward stepping
  // back nor as a round on the findings.
  const hand = Boolean(lastRoundQueuedBy(db, ticket));
  const run = o.epoch !== undefined ? workers.find(db, { ticket, epoch: o.epoch }) : workers.latest(db, ticket);
  // A script's round (a rebase, say) ran no model on the findings: it isn't a round of fixes on them, toward stepping
  // back or toward handing them to the lead.
  const script = Boolean(run && isScriptRoute(run.route));
  prItems.endRound(db, pr, now, !hand && !script);
  event(db, actor, "pr_round", ticket, {
    pr,
    round: roundsRun(db, pr) + 1,
    items,
    // The head the run left: whether a script's round moved the work (src/tasks/stage-roles.ts scriptSpent).
    ...(run ? { epoch: run.epoch } : {}),
    head: (run ? pushedTo(db, ticket, run.started_at) : null) ?? prs.get(db, pr)?.head_sha ?? null,
    ...(hand ? { hand: true } : {}),
    ...(script ? { script: true } : {}),
  });
  if (!run || !script) {
    if (!o.failed && o.handedOver !== false) useGuidance(db, actor, pr, ticket, `${ticket}#${run?.epoch ?? o.epoch ?? 0}`, now);
    return null;
  }
  const waiting = pendingGuidance(db, pr);
  const row = prs.get(db, pr);
  if (o.failed || !waiting.length || row?.state !== "OPEN") return null;
  // Queued again by the guidance's author's hand: the findings of the latest read go with it.
  const read = JSON.parse(row.status) as { items?: { key: string; fp?: string }[] };
  for (const i of read.items ?? []) prItems.markPendingKeepFingerprint(db, pr, i.key, now, i.fp ?? null);
  const by = (waiting[0] as (typeof waiting)[number]).by;
  const next = (read.items ?? []).map((i) => i.key);
  event(db, "radar", "pr_round_queued", ticket, { pr, round: roundsRun(db, pr) + 1, items: next, by, guidance: true });
  return `${by}'s brief for ${pr} waits for a round a model runs: ${run.role ?? "the role that ran"} is a script`;
}
