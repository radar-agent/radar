// Keeping trackers in step with Radar's work, on each pass of the conductor: issues go to In Review when their PR
// opens and to Done when it merges (unless the repo's tracker moves them itself), a parent issue closes only once every
// child is settled, relations between tickets with issues are mirrored, queued work in a repo that requires issues gets
// one filed, an issue Radar filed and the lead replaced is marked a duplicate, an issue Radar filed tells its ticket's
// story (its description rewritten as the story changes, src/tasks/story.ts) and each note becomes a comment on the
// issue the ticket finishes, an issue Radar filed moves to its ticket's project and milestone as they change
// (src/trackers/place.ts), an epic gets its issue once one of its children has one, and what workers read of linked
// records is kept fresh. Everything reads what Radar recorded (events, rows), never what another part calls: each change is
// queued (issue_moves) and tried until it goes through, with the tries spaced out, and a change that never does is
// news to the lead.

import { type Actor, type Db, event } from "../data/db.ts";
import * as cursors from "../data/tables/cursors.ts";
import * as prs from "../data/tables/prs.ts";
import { OutboundError, outbound } from "../forge/outbound.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { streamOf } from "../tasks/streams.ts";
import { getTicket } from "../tasks/tickets.ts";
import * as links from "./data/issue-links.ts";
import * as moves from "./data/issue-moves.ts";
import { blockingWithoutIssue, epicsWithoutIssue, eventsAfter, lastSeq, openFiled, staleLinks, withoutIssue } from "./data/queries.ts";
import * as ticketLinks from "./data/ticket-links.ts";
import * as prIssues from "./data/tracker-prs.ts";
import { trackerByName } from "./index.ts";
import {
  claimed,
  createIssue,
  describeIssue,
  enqueue,
  IssueError,
  issueDraft,
  keyInTitle,
  keysIn,
  linkIssue,
  parentIssueOf,
  placeIssue,
  queuePlace,
  queueRelation,
  queueUnblock,
  repoTracker,
  snapshotOf,
  ticketsWithoutIssue,
  ticketTracker,
} from "./issues.ts";
import { finished, settled } from "./tracker.ts";

export type SyncCtx = { db: Db; home: Home; log: Logger };

const CURSOR = "trackers";
const KINDS = [
  "pr_created",
  "trunk_pr",
  "pr_closed",
  "relation_added",
  "relation_removed",
  "story_changed",
  "acceptance_met",
  "story_noted",
  "updated",
  "ticket_placed",
  "tracker_set",
] as const;
/** A ticket's fields its issue's description shows: a change to one rewrites it. */
const DESCRIBED = ["title", "brief", "acceptance"];
const ACTOR: Actor = "radar";
/** Tries before a change is given up and the lead told. */
export const MAX_TRIES = 6;
/** How long a parent issue is re-checked for its children all being finished, before Radar stops watching it. */
export const SETTLE_FOR_MS = 30 * 24 * 3_600_000;
const SETTLE_EVERY_MS = 3_600_000;
/** How long Radar gives a tracker that closes its own issues to close one, before looking at its parent. */
const SETTLE_AFTER_MS = 10 * 60_000;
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
    if (e.kind === "relation_added") {
      queueRelation(db, String(p.src), String(p.kind), String(p.dst));
      if (p.kind === "parent_of" || p.kind === "discovered_from") queuePlace(db, String(p.dst), `${String(p.src)} ${String(p.kind)} it`);
    } else if (e.kind === "relation_removed") {
      if (p.kind === "blocks") queueUnblock(db, String(p.src), String(p.dst));
    } else if (e.kind === "ticket_placed") {
      if (e.ticket) queuePlace(db, e.ticket, "its place was set");
    } else if (e.kind === "tracker_set") {
      const repo = p.repo ? String(p.repo) : null;
      const inStream = (id: string) => {
        const t = getTicket(db, id);
        return !!t && streamOf(db, t).stream === String(p.stream);
      };
      for (const id of openFiled(db, repo).filter((x) => repo || inStream(x)))
        queuePlace(db, id, `${repo ? `repo ${repo}` : `stream ${String(p.stream)}`}'s tracker setting changed`);
    } else if (e.kind === "updated" && "labels" in ((p.changes as Record<string, unknown>) ?? {})) {
      if (e.ticket) queuePlace(db, e.ticket, "its labels changed");
    } else if (e.kind === "story_noted" || e.kind === "story_changed" || e.kind === "acceptance_met" || e.kind === "updated") {
      if (e.ticket) queueStory(db, e.ticket, e.kind, p);
    } else {
      const pr = e.kind === "pr_closed" || e.kind === "pr_created" ? prs.get(db, String(p.pr)) : null;
      const repo = e.kind === "trunk_pr" ? String(p.repo) : (pr?.repo ?? (e.ticket ? getTicket(db, e.ticket)?.repo : null));
      const head = e.kind === "trunk_pr" ? String(p.trunk) : e.kind === "pr_created" ? String(p.branch) : pr?.head_ref;
      const named = repo && head ? prIssues.get(db, repo, head) : undefined;
      const what = e.kind === "pr_closed" ? `${String(p.pr)} ${String(p.state).toLowerCase()}` : `${String(p.pr ?? p.url)} opened`;
      // A tracker that moves its own issues as their PRs do (its integration with the forge) is only read.
      const itself = repo ? repoTracker(db, repo)?.row.moves === "tracker" : false;
      for (const i of named?.issues ?? []) {
        if (e.kind !== "pr_closed") {
          if (!itself) enqueue(db, { tracker: named?.tracker as string, key: i.key, action: "review", why: what });
        } else if (p.state === "MERGED" && !(itself && i.closes))
          // A PR that only names its issue leaves it to close with its children (settle); one that closes it, closes it.
          enqueue(db, { tracker: named?.tracker as string, key: i.key, action: i.closes ? "done" : "settle", why: what });
        else if (p.state === "MERGED") {
          // The tracker closes the issue itself; its parent (an epic's, a case's issue) is looked at once it has.
          const parent = parentIssueOf(db, named?.tracker as string, i.key);
          if (parent)
            enqueue(db, {
              tracker: named?.tracker as string,
              key: parent,
              action: "settle",
              why: `${what}: ${i.key} closes`,
              at: nowMs() + SETTLE_AFTER_MS,
            });
        }
      }
    }
    cursors.advance(db, CURSOR, e.seq);
  }
  return evs.length;
}

/** A ticket's story reaching its issues: a note is a comment on each issue its work finishes; a change to the story (or
 *  to the title, brief or acceptance it shows) rewrites the description of each issue Radar filed for it, once however
 *  many changes are waiting, from the story as it is when the rewrite runs. */
function queueStory(db: Db, ticket: string, kind: string, p: Record<string, unknown>): void {
  const own = ticketLinks.ofTicket(db, ticket).filter((l) => l.role === "finishes" && trackerByName(l.service));
  if (kind === "story_noted") {
    for (const l of own)
      if (trackerByName(l.service)?.comment)
        moves.insert(db, {
          tracker: l.service,
          key: l.key,
          action: "comment",
          other: ticket,
          text: String(p.text ?? ""),
          why: "a note on its story",
          next_at: nowMs(),
          created_at: nowMs(),
        });
    return;
  }
  if (kind === "updated" && !Object.keys((p.changes as Record<string, unknown>) ?? {}).some((k) => DESCRIBED.includes(k))) return;
  for (const l of own)
    if (l.filed && !l.kept && trackerByName(l.service)?.update)
      enqueue(db, { tracker: l.service, key: l.key, action: "describe", other: ticket, why: "its story changed" });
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
  if (m.action === "describe") {
    try {
      await describeIssue({ db: c.db, home: c.home, actor: ACTOR }, m.other as string, m.key);
    } catch (e) {
      if (e instanceof IssueError) throw new GiveUp(e.message);
      throw e;
    }
    return "done";
  }
  if (m.action === "comment") {
    if (!tracker.comment) throw new GiveUp(`${tracker.label} can't take comments here`);
    try {
      outbound({ "the comment": m.text });
    } catch (e) {
      if (e instanceof OutboundError) throw new GiveUp(e.message);
      throw e;
    }
    await tracker.comment(c, m.key, (m.text ?? "").trim());
    event(c.db, ACTOR, "issue_commented", m.other, { tracker: m.tracker, key: m.key, chars: (m.text ?? "").trim().length });
    return "done";
  }
  if (m.action === "duplicate") {
    if (!tracker.duplicate)
      throw new GiveUp(`${tracker.label} can't mark duplicates here: close ${m.key} by hand as a duplicate of ${m.other}`);
    await tracker.duplicate(c, m.key, m.other as string);
    event(c.db, ACTOR, "issue_duplicate_closed", null, { tracker: m.tracker, key: m.key, of: m.other });
    return "done";
  }
  if (m.action === "place") {
    try {
      await placeIssue({ db: c.db, home: c.home, actor: ACTOR }, m.other as string, m.key);
    } catch (e) {
      if (e instanceof IssueError) throw new GiveUp(e.message);
      throw e;
    }
    return "done";
  }
  if (m.action === "unblock") {
    if (!tracker.unblock) throw new GiveUp(`${tracker.label} can't take a block away: remove it there by hand`);
    await tracker.unblock(c, m.key, m.other as string);
    links.remove(c.db, { tracker: m.tracker, a: m.key, kind: "blocks", b: m.other as string });
    return "done";
  }
  if (m.action === "blocks" || m.action === "parent" || m.action === "related") {
    await tracker.relate(c, m.key, m.action, m.other as string);
    links.insert(c.db, { tracker: m.tracker, a: m.key, kind: m.action, b: m.other as string, at: nowMs() });
    return "done";
  }
  // settle: a parent closes once every child is settled (deployed, where its workflow records deploys), and then its
  // own parent is looked at.
  const issue = await tracker.lookup(c, m.key);
  if (finished(issue.state) || !issue.children.length) return "done";
  if (!issue.children.every(settled)) return "later";
  await tracker.move(c, m.key, "done");
  event(c.db, ACTOR, "issue_parent_closed", null, { tracker: m.tracker, key: m.key, children: issue.children.map((x) => x.key) });
  if (issue.parent) enqueue(c.db, { tracker: m.tracker, key: issue.parent, action: "settle", why: `${m.key} done` });
  return "done";
}

/** A change that can never go through: given up at once, and the lead told. */
class GiveUp extends Error {}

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
      if (tries < MAX_TRIES && !(e instanceof GiveUp)) moves.patch(c.db, m.id, { tries, next_at: now + backoff(tries), last_error: why });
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
/** How long new work waits before Radar files its issue, so whoever filed the ticket links or files one first. */
export const FILE_AFTER_MS = 5 * 60_000;

/** Files an issue for queued work (todo, running or in review: a proposal in the backlog waits until it's queued) in a
 *  repo that requires them and has a team to file in, and for an open epic once one of its children has one (so the
 *  children sit under it), once it has gone FILE_AFTER_MS without one and nobody is filing or linking one now. Work whose title starts with an issue's key is linked to that issue instead. Work whose summary
 *  names Radar's ids, or whose repo has no team, is left for the lead (the briefing lists it). */
export async function fileMissing(c: SyncCtx, now = nowMs()): Promise<void> {
  // An epic that names an issue already is that issue's: the lead links it (the briefing says so).
  const epics = epicsWithoutIssue(c.db)
    .map((id) => getTicket(c.db, id))
    .filter((t): t is NonNullable<typeof t> => {
      const rt = t ? ticketTracker(c.db, t) : null;
      return !!t && !!rt && !keysIn(rt.tracker, `${t.title}\n${t.brief}`).length;
    });
  // Work that blocks or waits on work with an issue gets one too, so the tracker shows the block.
  const blocking = blockingWithoutIssue(c.db)
    .map((id) => getTicket(c.db, id))
    .filter((t): t is NonNullable<typeof t> => !!t && t.type !== "epic");
  const seen = new Set<string>();
  const all = [...ticketsWithoutIssue(c.db, withoutIssue(c.db)), ...epics, ...blocking].filter((t) => !seen.has(t.id) && !!seen.add(t.id));
  for (const t of all) {
    const rt = ticketTracker(c.db, t);
    if (!rt) continue;
    const titled = keyInTitle(rt.tracker, t.title);
    if (!titled && (!rt.row.team || issueDraft(c.db, rt.tracker, t).problem)) continue;
    if (now - t.created_at < FILE_AFTER_MS || claimed(c.db, t.id, now)) continue;
    const tried = createTried.get(t.id);
    if (tried !== undefined && tried > now - CREATE_RETRY_MS) continue;
    createTried.set(t.id, now);
    try {
      const ctx = { db: c.db, home: c.home, actor: ACTOR };
      if (titled) await linkIssue(ctx, t.id, titled);
      else await createIssue(ctx, t.id);
    } catch (e) {
      // The lead hears of the first failure; later tries, hourly, only succeed or stay quiet.
      if (tried === undefined)
        event(c.db, ACTOR, "issue_create_failed", t.id, { tracker: rt.tracker.name, why: (e as Error).message.slice(0, 500) });
    }
  }
}

/** How often what workers read of a linked record is read again, and how many a pass reads. */
const REFRESH_MS = 3_600_000;
const REFRESH_PER_PASS = 10;

/** Reads again the linked records of open tickets last read over an hour ago, a few a pass, so a worker starting on
 *  one reads what its tracker says now. A record that can't be read keeps what was read before. */
export async function refreshLinked(c: SyncCtx, now = nowMs()): Promise<void> {
  for (const l of staleLinks(c.db, now - REFRESH_MS, REFRESH_PER_PASS)) {
    const tracker = trackerByName(l.service);
    try {
      if (!tracker) throw new Error(`no tracker called ${l.service}`);
      const issue = await tracker.lookup(c, l.key);
      ticketLinks.patch(c.db, l, { title: issue.title, url: issue.url, snapshot: snapshotOf(issue), read_at: now });
    } catch (e) {
      ticketLinks.patch(c.db, l, { read_at: now });
      c.log.warn("trackers.read_failed", `couldn't read ${l.key}`, { why: (e as Error).message.slice(0, 200) });
    }
  }
}

/** One pass: what happened becomes queued changes, missing issues are filed, due changes are made, and linked records
 *  are read again. */
export async function syncTrackers(c: SyncCtx): Promise<void> {
  queueFromEvents(c.db);
  await fileMissing(c);
  await applyDue(c);
  await refreshLinked(c);
}

/** For tests: forget when issues were last tried. */
export const forgetTries = () => createTried.clear();

/** The changes given up on or still failing, newest first: for the lead's briefing. */
export const stuckMoves = (db: Db): moves.IssueMoveRow[] =>
  moves.list(db, {}, { order: [["id", "desc"]], limit: 200 }).filter((m) => m.ended === "failed" || (m.ended === null && m.tries > 0));
