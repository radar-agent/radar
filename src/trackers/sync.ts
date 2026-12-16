// Keeping trackers in step with Radar's work, on each pass of the conductor: issues go to In Review when their PR
// opens and to Done when it merges, a parent issue closes only once every child is finished, relations between tickets
// with issues are mirrored, and queued work in a repo that requires issues gets one filed. Everything reads what Radar
// recorded (events, rows), never what another part calls: each change is queued (issue_moves) and tried until it goes
// through, with the tries spaced out, and a change that never does is news to the lead.

import { type Actor, type Db, event } from "../data/db.ts";
import * as cursors from "../data/tables/cursors.ts";
import * as prs from "../data/tables/prs.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { getTicket } from "../tasks/tickets.ts";
import * as links from "./data/issue-links.ts";
import * as moves from "./data/issue-moves.ts";
import { eventsAfter, lastSeq, withoutIssue } from "./data/queries.ts";
import * as prIssues from "./data/tracker-prs.ts";
import { trackerByName } from "./index.ts";
import { createIssue, enqueue, issueTextProblem, queueRelation, repoTracker, ticketsWithoutIssue } from "./issues.ts";
import { finished } from "./tracker.ts";

export type SyncCtx = { db: Db; home: Home; log: Logger };

const CURSOR = "trackers";
const KINDS = ["pr_created", "trunk_pr", "pr_closed", "relation_added"] as const;
const ACTOR: Actor = "radar";
/** Tries before a change is given up and the lead told. */
export const MAX_TRIES = 6;
/** How long a parent issue is re-checked for its children all being finished, before Radar stops watching it. */
export const SETTLE_FOR_MS = 30 * 24 * 3_600_000;
const SETTLE_EVERY_MS = 3_600_000;
const backoff = (tries: number) => Math.min(6 * 3_600_000, 60_000 * 2 ** tries);

/** Turns what happened since the last pass into queued changes: a PR opened or merged moves its issues, a relation
 *  between tickets with issues is mirrored. Starts from now the first time, so history isn't replayed. */
export function queueFromEvents(db: Db): number {
  const at = cursors.get(db, CURSOR)?.seq;
  if (at === undefined) {
    cursors.set(db, CURSOR, lastSeq(db));
    return 0;
  }
  const evs = eventsAfter(db, KINDS, at);
  for (const e of evs) {
    const p = e.payload as Record<string, unknown>;
    if (e.kind === "relation_added") queueRelation(db, String(p.src), String(p.kind), String(p.dst));
    else {
      const pr = e.kind === "pr_closed" || e.kind === "pr_created" ? prs.get(db, String(p.pr)) : null;
      const repo = e.kind === "trunk_pr" ? String(p.repo) : (pr?.repo ?? (e.ticket ? getTicket(db, e.ticket)?.repo : null));
      const head = e.kind === "trunk_pr" ? String(p.trunk) : e.kind === "pr_created" ? String(p.branch) : pr?.head_ref;
      const named = repo && head ? prIssues.get(db, repo, head) : undefined;
      const what = e.kind === "pr_closed" ? `${String(p.pr)} ${String(p.state).toLowerCase()}` : `${String(p.pr ?? p.url)} opened`;
      for (const i of named?.issues ?? []) {
        if (e.kind !== "pr_closed") enqueue(db, { tracker: named?.tracker as string, key: i.key, action: "review", why: what });
        else if (p.state === "MERGED")
          // A PR that only names its issue leaves it to close with its children (settle); one that closes it, closes it.
          enqueue(db, { tracker: named?.tracker as string, key: i.key, action: i.closes ? "done" : "settle", why: what });
      }
    }
    cursors.advance(db, CURSOR, e.seq);
  }
  return evs.length;
}

/** Makes one queued change. Returns false when it should be tried again later. */
async function apply(c: SyncCtx, m: moves.IssueMoveRow): Promise<"done" | "later"> {
  const tracker = trackerByName(m.tracker);
  if (!tracker) throw new Error(`no tracker called ${m.tracker}`);
  if (m.action === "review" || m.action === "done") {
    await tracker.move(c, m.key, m.action);
    if (m.action === "done") {
      const issue = await tracker.lookup(c, m.key);
      if (issue.parent) enqueue(c.db, { tracker: m.tracker, key: issue.parent, action: "settle", why: `${m.key} done` });
    }
    return "done";
  }
  if (m.action === "blocks" || m.action === "parent") {
    await tracker.relate(c, m.key, m.action, m.other as string);
    links.insert(c.db, { tracker: m.tracker, a: m.key, kind: m.action, b: m.other as string, at: nowMs() });
    return "done";
  }
  // settle: a parent closes once every child is finished, and then its own parent is looked at.
  const issue = await tracker.lookup(c, m.key);
  if (finished(issue.state) || !issue.children.length) return "done";
  if (!issue.children.every((x) => x.finished)) return "later";
  await tracker.move(c, m.key, "done");
  event(c.db, ACTOR, "issue_parent_closed", null, { tracker: m.tracker, key: m.key, children: issue.children.map((x) => x.key) });
  if (issue.parent) enqueue(c.db, { tracker: m.tracker, key: issue.parent, action: "settle", why: `${m.key} done` });
  return "done";
}

/** Makes the queued changes that are due. A failure is tried again later, spaced out; after MAX_TRIES it's given up
 *  and the lead hears (`issue_sync_failed`). A parent whose children aren't all finished is looked at again hourly,
 *  for SETTLE_FOR_MS. */
export async function applyDue(c: SyncCtx, now = nowMs()): Promise<void> {
  for (const m of moves.due(c.db, now)) {
    try {
      const r = await apply(c, m);
      if (r === "done") moves.patch(c.db, m.id, { ended: "done", ended_at: nowMs(), tries: m.tries + 1 });
      else if (now - m.created_at > SETTLE_FOR_MS) moves.patch(c.db, m.id, { ended: "dropped", ended_at: nowMs() });
      else moves.patch(c.db, m.id, { next_at: now + SETTLE_EVERY_MS });
    } catch (e) {
      const why = (e as Error).message.slice(0, 500);
      const tries = m.tries + 1;
      if (tries < MAX_TRIES) moves.patch(c.db, m.id, { tries, next_at: now + backoff(tries), last_error: why });
      else {
        moves.patch(c.db, m.id, { tries, ended: "failed", ended_at: nowMs(), last_error: why });
        event(c.db, ACTOR, "issue_sync_failed", null, { tracker: m.tracker, key: m.key, action: m.action, other: m.other, why });
      }
    }
  }
}

/** When a ticket's issue was last tried and failed, so the next try waits. Kept for the conductor's life. */
const createTried = new Map<string, number>();
const CREATE_RETRY_MS = 3_600_000;

/** Files an issue for queued work (todo, running or in review: a proposal in the backlog waits until it's queued) in a
 *  repo that requires them and has a team to file in. Work whose title or brief names Radar's ids, or whose repo has no
 *  team, is left for the lead (the briefing lists it). */
export async function fileMissing(c: SyncCtx, now = nowMs()): Promise<void> {
  for (const t of ticketsWithoutIssue(c.db, withoutIssue(c.db))) {
    const rt = repoTracker(c.db, t.repo);
    if (!rt?.row.team || issueTextProblem(t.title, t.brief)) continue;
    const tried = createTried.get(t.id);
    if (tried !== undefined && tried > now - CREATE_RETRY_MS) continue;
    createTried.set(t.id, now);
    try {
      await createIssue({ db: c.db, home: c.home, actor: ACTOR }, t.id);
    } catch (e) {
      // The lead hears of the first failure; later tries, hourly, only succeed or stay quiet.
      if (tried === undefined)
        event(c.db, ACTOR, "issue_create_failed", t.id, { tracker: rt.tracker.name, why: (e as Error).message.slice(0, 500) });
    }
  }
}

/** One pass: what happened becomes queued changes, missing issues are filed, and due changes are made. */
export async function syncTrackers(c: SyncCtx): Promise<void> {
  queueFromEvents(c.db);
  await fileMissing(c);
  await applyDue(c);
}

/** For tests: forget when issues were last tried. */
export const forgetTries = () => createTried.clear();

/** The changes given up on or still failing, newest first: for the lead's briefing. */
export const stuckMoves = (db: Db): moves.IssueMoveRow[] =>
  moves.list(db, {}, { order: [["id", "desc"]], limit: 200 }).filter((m) => m.ended === "failed" || (m.ended === null && m.tries > 0));
