// Reads the PR follower (src/prs/prs.ts, rounds.ts, stepback.ts) makes across tables: rounds in the event log,
// the tickets tied to a PR, and the step-back counting window.

import { type Static, Type } from "typebox";
import { type Db, stmt } from "../db.ts";
import { Nullable } from "../table.ts";
import * as jobRuns from "../tables/job-runs.ts";

/** When the PR follower last read the git hosts, and why its latest try failed, if it did (then every PR shown is as old
 *  as `at`). `note`: what the last good read said of itself (src/prs/follow.ts). */
export function lastPoll(db: Db): { at: number | null; note: string | null; failed: { at: number; why: string } | null } {
  const last = (status: string) => jobRuns.find(db, { job: "pr-poll", status }, { order: [["at", "desc"]] });
  const ok = last("ok");
  const bad = last("error");
  return {
    at: ok?.at ?? null,
    note: ok?.note ?? null,
    failed: bad && bad.at > (ok?.at ?? 0) ? { at: bad.at, why: bad.note ?? "" } : null,
  };
}

/** The last event's seq (0 with none). */
export const lastSeq = (db: Db): number => (stmt(db, "SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;

/** The PRs that had a round queued after event `seq` (`pr_round_queued`), in order. */
export const roundsQueuedSince = (db: Db, seq: number): string[] =>
  (
    stmt(db, "SELECT DISTINCT json_extract(payload, '$.pr') AS pr FROM events WHERE kind = 'pr_round_queued' AND seq > ? ORDER BY seq").all(
      seq,
    ) as { pr: string }[]
  ).map((r) => r.pr);

/** Rounds a worker has run on a PR, all told (`pr_round` events). */
export const roundsRun = (db: Db, pr: string): number =>
  (stmt(db, "SELECT COUNT(*) AS n FROM events WHERE kind = 'pr_round' AND json_extract(payload, '$.pr') = ?").get(pr) as { n: number }).n;

/** The head and words of the PR's last "ready" announcement (`pr_settled`), if it had one. */
export const lastSettled = (db: Db, pr: string): { head: string | null; waiting: string | null } | undefined =>
  stmt(
    db,
    "SELECT json_extract(payload, '$.head') AS head, json_extract(payload, '$.waiting') AS waiting FROM events WHERE kind = 'pr_settled' AND json_extract(payload, '$.pr') = ? ORDER BY seq DESC LIMIT 1",
  ).get(pr) as { head: string | null; waiting: string | null } | undefined;

/** Who queued the ticket's latest round by hand (`pr_round_queued` with a `by`); null when the follower queued it, and
 *  undefined when none was queued. */
export const lastRoundQueuedBy = (db: Db, ticket: string): string | null | undefined =>
  (
    stmt(
      db,
      "SELECT json_extract(payload, '$.by') AS by FROM events WHERE ticket = ? AND kind = 'pr_round_queued' ORDER BY seq DESC LIMIT 1",
    ).get(ticket) as { by: string | null } | undefined
  )?.by;

/** The open step-back ticket for a PR (labelled `pr:<key>`), if one is waiting or running. */
export const openStepBack = (db: Db, pr: string): string | null =>
  (
    stmt(
      db,
      "SELECT id FROM tickets WHERE stage = 'stepback' AND status IN ('backlog','todo','in_progress','review') AND labels LIKE ? ORDER BY created_at DESC LIMIT 1",
    ).get(`%"pr:${pr}"%`) as { id: string } | undefined
  )?.id ?? null;

/** When the PR's step-back window starts: its last step-back, the decision on (or cancelling of) one, or the last time
 *  it waited only on people or the merge queue (`pr_waiting`); 0 if never. `queue: false`: a wait on the merge queue
 *  doesn't start it (the window for the queue's own removals, which come back only after the PR goes back in). */
export const stepBackSince = (db: Db, pr: string, o: { queue?: boolean } = {}): number =>
  (
    stmt(
      db,
      `SELECT MAX(COALESCE((SELECT MAX(at) FROM events WHERE (kind = 'pr_stepback' OR (kind = 'pr_waiting' AND (? OR json_extract(payload, '$.on') IS NOT 'merge-queue'))) AND json_extract(payload, '$.pr') = ?), 0),
                COALESCE((SELECT MAX(e.at) FROM events e JOIN tickets t ON t.id = e.ticket
                          WHERE t.stage = 'stepback' AND t.labels LIKE ?
                            AND (e.kind = 'proposal_decided' OR (e.kind IN ('status', 'released') AND json_extract(e.payload, '$.to') = 'cancelled'))), 0)) AS at`,
    ).get(o.queue === false ? 0 : 1, pr, `%"pr:${pr}"%`) as { at: number }
  ).at;

/** The PR's last recorded wait (`pr_waiting`): its seq and what it waited on. */
export function lastWaiting(db: Db, pr: string): { seq: number; on: string } | null {
  const r = stmt(
    db,
    "SELECT seq, json_extract(payload, '$.on') AS on_ FROM events WHERE kind = 'pr_waiting' AND json_extract(payload, '$.pr') = ? ORDER BY seq DESC LIMIT 1",
  ).get(pr) as { seq: number; on_: string } | undefined;
  return r ? { seq: r.seq, on: r.on_ } : null;
}

/** Whether the PR's wait in this state (`pr_waiting`'s `key`) is already recorded. */
export const waitingNoted = (db: Db, pr: string, key: string): boolean =>
  stmt(
    db,
    "SELECT 1 FROM events WHERE kind = 'pr_waiting' AND json_extract(payload, '$.pr') = ? AND json_extract(payload, '$.key') = ? LIMIT 1",
  ).get(pr, key) !== undefined;

/** Whether `reviewer`'s review `review` on the PR was re-requested already, or tried and refused (`pr_rerequested`,
 *  `pr_rerequest_failed`, each listing its `requests`). */
export const rerequestedFor = (db: Db, pr: string, reviewer: string, review: string): boolean =>
  stmt(
    db,
    `SELECT 1 FROM events e WHERE e.kind IN ('pr_rerequested', 'pr_rerequest_failed') AND json_extract(e.payload, '$.pr') = ?
       AND EXISTS (SELECT 1 FROM json_each(e.payload, '$.requests') j
                   WHERE json_extract(j.value, '$.reviewer') = ? AND json_extract(j.value, '$.review') = ?) LIMIT 1`,
  ).get(pr, reviewer, review) !== undefined;

/** Whether the person's review was requested on the PR by Radar already, or tried and refused. */
export const reviewAsked = (db: Db, pr: string): boolean =>
  stmt(
    db,
    "SELECT 1 FROM events WHERE kind IN ('pr_review_requested', 'pr_review_request_failed') AND json_extract(payload, '$.pr') = ? LIMIT 1",
  ).get(pr) !== undefined;

/** Rounds the follower ran on a PR since `since`, with a model: a round queued by hand (`hand`) or run by a script role (`script`) isn't counted. */
export const followerRoundsSince = (db: Db, pr: string, since: number): number =>
  (
    stmt(
      db,
      "SELECT COUNT(*) AS n FROM events WHERE kind = 'pr_round' AND json_extract(payload, '$.pr') = ? AND at > ? AND json_extract(payload, '$.hand') IS NULL AND json_extract(payload, '$.script') IS NULL",
    ).get(pr, since) as { n: number }
  ).n;

export const BranchTicket = Type.Object({ id: Type.String(), title: Type.String(), branch: Type.String(), status: Type.String() });
export type BranchTicket = Static<typeof BranchTicket>;

/** A repo's open (todo, backlog, review) tickets that work on a branch of their own. */
export const openTicketsWithBranch = (db: Db, repo: string): BranchTicket[] =>
  stmt(
    db,
    "SELECT id, title, branch, status FROM tickets WHERE repo = ? AND status IN ('todo','backlog','review') AND branch IS NOT NULL",
  ).all(repo) as BranchTicket[];

export const TicketTitle = Type.Object({ id: Type.String(), title: Type.String() });
export type TicketTitle = Static<typeof TicketTitle>;

/** A repo's open (backlog, todo, review) tickets, most recently updated first. */
export const openTicketsInRepo = (db: Db, repo: string): TicketTitle[] =>
  stmt(db, "SELECT id, title FROM tickets WHERE repo = ? AND status IN ('backlog','todo','review') ORDER BY updated_at DESC").all(
    repo,
  ) as TicketTitle[];

export const TicketSummary = Type.Object({ id: Type.String(), title: Type.String(), status: Type.String() });
export type TicketSummary = Static<typeof TicketSummary>;

/** A ticket's id, title and status (what `radar pr sync --dry-run` shows next to each PR). */
export const ticketSummary = (db: Db, id: string): TicketSummary | undefined =>
  stmt(db, "SELECT id, title, status FROM tickets WHERE id = ?").get(id) as TicketSummary | undefined;

/** Tickets of a PR waiting for a worker (queued, or their run wants one): its own ticket, or a step-back labelled with
 *  it. */
export const queuedForPr = (db: Db, ticket: string, pr: string): { id: string }[] =>
  stmt(
    db,
    "SELECT id FROM tickets WHERE (status = 'todo' OR (status = 'in_progress' AND claimed_by IS NULL AND wants_worker = 1)) AND (id = ? OR (stage = 'stepback' AND labels LIKE ?))",
  ).all(ticket, `%"pr:${pr}"%`) as {
    id: string;
  }[];

/** Step-backs on a PR parked in the backlog. */
export const parkedStepBacks = (db: Db, pr: string): { id: string }[] =>
  stmt(db, "SELECT id FROM tickets WHERE status = 'backlog' AND stage = 'stepback' AND labels LIKE ?").all(`%"pr:${pr}"%`) as {
    id: string;
  }[];

/** A consistent copy of the whole database at `path` (VACUUM INTO): what a dry run works on. */
export const copyDatabase = (db: Db, path: string): void => {
  db.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
};

export const TiedTicket = Type.Object({
  id: Type.String(),
  status: Type.String(),
  claimed_by: Type.Union([Type.String(), Type.Null()]),
  stage: Nullable(Type.String()),
  branch: Nullable(Type.String()),
});
export type TiedTicket = Static<typeof TiedTicket>;

/** Open tickets tied to a PR: its own ticket (`own`), step-backs labelled with it, and tickets in its repo working its
 *  head branch or Radar's review branch for it. Left out: tickets handed to the lead because the PR was gone before
 *  they started (`pr_gone_before_start`) or its base build was red (`pr_base_build`), and follow-ups (related to, or
 *  discovered from, its own ticket). */
export const openTiedTickets = (
  db: Db,
  pr: { key: string; own: string | null; repo: string | null; head: string | null; reviewBranch: string | null },
): TiedTicket[] =>
  stmt(
    db,
    `SELECT id, status, claimed_by, stage, branch FROM tickets t
     WHERE status IN ('backlog','todo','in_progress','review')
       AND (id = ?1 OR (stage = 'stepback' AND labels LIKE ?2) OR (repo = ?3 AND branch IS NOT NULL AND branch IN (?4, ?5)))
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ticket = t.id AND json_extract(e.payload, '$.pr') = ?6
                         AND (e.kind = 'pr_gone_before_start' OR (e.kind = 'pr_base_build' AND json_extract(e.payload, '$.result') = 'red')))
       AND (id = ?1 OR NOT EXISTS (SELECT 1 FROM relations r WHERE r.kind IN ('discovered_from', 'related')
                                  AND ((r.src = ?1 AND r.dst = t.id) OR (r.dst = ?1 AND r.src = t.id))))
     ORDER BY created_at`,
  ).all(pr.own ?? "", `%"pr:${pr.key}"%`, pr.repo ?? "", pr.head ?? "", pr.reviewBranch ?? "", pr.key) as TiedTicket[];

/** Open asks about a PR: one whose context names it (`pr-escalation:<key>|…`, `pr-close:<key>|…`, `review-draft:<key>|<head>`),
 *  or one on any of `tickets`. */
export const openAsksAboutPr = (db: Db, key: string, tickets: string[]): { id: string }[] =>
  stmt(
    db,
    `SELECT id FROM asks a WHERE status = 'open'
       AND (ticket IN (SELECT value FROM json_each(?2))
            OR EXISTS (SELECT 1 FROM json_each(a.context) c
                       WHERE instr(c.value, ':' || ?1 || '|') > 0 OR substr(c.value, -length(?1) - 1) = ':' || ?1))
     ORDER BY created_at`,
  ).all(key, JSON.stringify(tickets)) as { id: string }[];

/** Whether the PR's closing on this head is already known: announced (`pr_closed`; one with no head counts for any),
 *  or done by Radar itself (`pr_closed_by_radar`). */
export const prClosedNoted = (db: Db, pr: string, head: string | null): boolean =>
  stmt(
    db,
    `SELECT 1 FROM events WHERE json_extract(payload, '$.pr') = ?
       AND (kind = 'pr_closed_by_radar' OR (kind = 'pr_closed' AND COALESCE(json_extract(payload, '$.head'), ?) = ?)) LIMIT 1`,
  ).get(pr, head ?? "", head ?? "") !== undefined;

/** PRs Radar knows that merged or closed. */
export const closedPrKeys = (db: Db): string[] =>
  (stmt(db, "SELECT key FROM prs WHERE state IN ('MERGED', 'CLOSED') ORDER BY key").all() as { key: string }[]).map((r) => r.key);

/** The PR in `repo` whose head branch is `ref`: an open one first, then the most recently updated (`open`: only open). */
export const prWithHead = (db: Db, repo: string, ref: string, open: boolean): { key: string } | undefined =>
  stmt(
    db,
    `SELECT key FROM prs WHERE repo = ? AND head_ref = ? AND state != 'DROPPED' ${open ? "AND state = 'OPEN'" : ""}
     ORDER BY state = 'OPEN' DESC, updated_at DESC LIMIT 1`,
  ).get(repo, ref) as { key: string } | undefined;

/** Whether `ticket` was handed to the lead because `pr` was gone before it started. */
export const goneBeforeStartNoted = (db: Db, ticket: string, pr: string): boolean =>
  stmt(db, "SELECT 1 FROM events WHERE ticket = ? AND kind = 'pr_gone_before_start' AND json_extract(payload, '$.pr') = ? LIMIT 1").get(
    ticket,
    pr,
  ) !== undefined;

/** Whether `ticket` was handed to the lead because `pr`'s base build was red after it merged. */
export const baseRedNoted = (db: Db, ticket: string, pr: string): boolean =>
  stmt(
    db,
    `SELECT 1 FROM events WHERE ticket = ? AND kind = 'pr_base_build' AND json_extract(payload, '$.pr') = ?
       AND json_extract(payload, '$.result') = 'red' LIMIT 1`,
  ).get(ticket, pr) !== undefined;

/** Merged PRs waiting on the base build of their merge commit. */
export const awaitingBaseBuild = (db: Db): { key: string }[] =>
  stmt(db, "SELECT key FROM prs WHERE state = 'MERGED' AND json_extract(base_build, '$.result') = 'waiting' ORDER BY key").all() as {
    key: string;
  }[];

/** The findings `ticket`'s latest round was handed (its `pr_round` event), or null when none ran. */
export const lastRoundItems = (db: Db, ticket: string): string[] | null => {
  const r = stmt(db, "SELECT payload FROM events WHERE ticket = ? AND kind = 'pr_round' ORDER BY seq DESC LIMIT 1").get(ticket) as
    | { payload: string }
    | undefined;
  return r ? ((JSON.parse(r.payload) as { items?: string[] }).items ?? []) : null;
};

/** Whether `ticket`'s already-done round was acted on (`pr_already_done`) since its last release. */
export const alreadyDoneNoted = (db: Db, pr: string, ticket: string): boolean =>
  stmt(
    db,
    `SELECT 1 FROM events WHERE kind = 'pr_already_done' AND json_extract(payload, '$.pr') = ?
       AND seq > COALESCE((SELECT MAX(seq) FROM events WHERE ticket = ? AND kind = 'released'), 0) LIMIT 1`,
  ).get(pr, ticket) !== undefined;

/** The ticket's latest brief change (an `updated` event that changed it): who made it and the brief it replaced; null
 *  when none is recorded. */
export const lastBriefEdit = (db: Db, ticket: string): { actor: string; old: string | null } | null =>
  (stmt(
    db,
    "SELECT actor, json_extract(payload, '$.changes.brief[0]') AS old FROM events WHERE ticket = ? AND kind = 'updated' AND json_extract(payload, '$.changes.brief') IS NOT NULL ORDER BY seq DESC LIMIT 1",
  ).get(ticket) as { actor: string; old: string | null } | undefined) ?? null;
