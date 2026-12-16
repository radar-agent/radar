// Tickets and their tracker issues: which tracker a repo uses, linking a ticket to an issue or filing one for it,
// marking work internal (no issue, with why), mirroring relations, and what a PR says so its tracker links it. A repo
// that requires issues gets no PR for its own work without one.

import { type Actor, type Db, event } from "../data/db.ts";
import * as relations from "../data/tables/relations.ts";
import * as repos from "../data/tables/repos.ts";
import { OutboundError, outbound } from "../forge/outbound.ts";
import type { Home } from "../lib/home.ts";
import { nowMs } from "../lib/time.ts";
import { PrError, type PrOpening } from "../prs/prs.ts";
import { STAGE, stageOf } from "../tasks/stages.ts";
import { canQueue, getTicket, mustGet, type Ticket } from "../tasks/tickets.ts";
import * as links from "./data/issue-links.ts";
import * as moves from "./data/issue-moves.ts";
import * as issues from "./data/ticket-issues.ts";
import * as prIssues from "./data/tracker-prs.ts";
import * as repoTrackers from "./data/tracker-repos.ts";
import { allTrackers, trackerByName } from "./index.ts";
import { type Issue, linkFor, type Tracker, titleFor } from "./tracker.ts";

export class IssueError extends Error {
  override name = "IssueError";
}

export type IssueCtx = { db: Db; home: Home; actor: Actor };

/** A repo's tracker setting and its adapter, or null when it has none (or names a tracker this Radar doesn't have). */
export function repoTracker(db: Db, repo: string | null | undefined): { row: repoTrackers.TrackerRepoRow; tracker: Tracker } | null {
  if (!repo) return null;
  const row = repoTrackers.get(db, repo);
  const tracker = row ? trackerByName(row.tracker) : null;
  return row && tracker ? { row, tracker } : null;
}

export type TrackerSetting = {
  tracker: string;
  team?: string | null;
  project?: string | null;
  milestone?: string | null;
  required?: boolean;
};

/** Sets which tracker a repo's team uses, where new issues go and whether its PRs must name one. Unsaid parts keep
 *  what they were. */
export function setRepoTracker(db: Db, actor: Actor, repo: string, s: TrackerSetting): repoTrackers.TrackerRepoRow {
  if (!repos.exists(db, { name: repo })) throw new IssueError(`no repo named ${repo} (radar repo list)`);
  if (!trackerByName(s.tracker))
    throw new IssueError(
      `no tracker called ${s.tracker}: ${allTrackers()
        .map((t) => t.name)
        .join(", ")}, or none to take it off`,
    );
  const was = repoTrackers.get(db, repo);
  const keep = was?.tracker === s.tracker;
  const pick = (v: string | null | undefined, old: string | null | undefined) =>
    v === undefined ? (keep ? (old ?? null) : null) : v || null;
  const row: repoTrackers.TrackerRepoRow = {
    repo,
    tracker: s.tracker,
    team: pick(s.team, was?.team),
    project: pick(s.project, was?.project),
    milestone: pick(s.milestone, was?.milestone),
    required: s.required === undefined ? (keep ? (was?.required ?? 0) : 0) : s.required ? 1 : 0,
    by: actor,
    at: nowMs(),
  };
  if (row.milestone && !row.project) throw new IssueError("a milestone belongs to a project: name the project too (--project)");
  repoTrackers.put(db, row);
  event(db, actor, "tracker_set", null, {
    repo,
    tracker: row.tracker,
    team: row.team,
    project: row.project,
    milestone: row.milestone,
    required: row.required === 1,
  });
  return row;
}

export function unsetRepoTracker(db: Db, actor: Actor, repo: string): void {
  if (repoTrackers.remove(db, repo)) event(db, actor, "tracker_set", null, { repo, tracker: null });
}

export const issueOf = (db: Db, ticket: string): issues.TicketIssueRow | null => issues.get(db, ticket) ?? null;

/** Whether a ticket's work needs an issue before its PR opens: its own work (not a PR's rounds, a review or a
 *  step-back) in a repo whose tracker requires issues. */
export function needsIssue(db: Db, t: Pick<Ticket, "repo" | "stage" | "type">): boolean {
  return !!repoTracker(db, t.repo)?.row.required && t.type !== "epic" && stageOf(t) === STAGE.build;
}

/** Filing, linking and exempting are the lead's and the person's: a worker says in its handoff which issue it is. */
export function mayFile(actor: Actor): void {
  if (!canQueue(actor))
    throw new IssueError(
      "linking, filing and exempting tracker issues is your lead's (today, Radar): say in your handoff which issue this work is for",
    );
}

function trackerFor(db: Db, t: Ticket): { row: repoTrackers.TrackerRepoRow; tracker: Tracker } {
  const rt = repoTracker(db, t.repo);
  if (!rt)
    throw new IssueError(
      t.repo
        ? `${t.repo} has no tracker: radar tracker set ${t.repo} --tracker <${allTrackers()
            .map((x) => x.name)
            .join("|")}> …`
        : `${t.id} isn't in a repo, so it has no tracker`,
    );
  return rt;
}

function record(db: Db, actor: Actor, t: Ticket, tracker: Tracker, issue: Issue, kind: "issue_linked" | "issue_created") {
  // An issue with children is named, never closed, by a PR: it closes once they all have (the settle move).
  const row: issues.TicketIssueRow = {
    ticket: t.id,
    tracker: tracker.name,
    key: issue.key,
    url: issue.url,
    title: issue.title,
    closes: issue.children.length ? 0 : 1,
    exempt: null,
    by: actor,
    at: nowMs(),
  };
  issues.put(db, row);
  event(db, actor, kind, t.id, { tracker: tracker.name, key: issue.key, url: issue.url, closes: row.closes === 1 });
  queueRelations(db, t.id);
  return row;
}

/** Links a ticket to an issue that exists (its key or URL), read from the tracker to check it and keep its title. */
export async function linkIssue(c: IssueCtx, ticket: string, ref: string): Promise<issues.TicketIssueRow> {
  const t = mustGet(c.db, ticket);
  const { tracker } = trackerFor(c.db, t);
  const key = tracker.parse(ref);
  if (!key) throw new IssueError(`${ref} isn't a ${tracker.label} issue's key or link`);
  return record(c.db, c.actor, t, tracker, await tracker.lookup(c, key), "issue_linked");
}

/** Why `text` can't go to a tracker as an issue: Radar's ids stay inside Radar, as in a PR. Null when it can. */
export function issueTextProblem(title: string, description: string): string | null {
  try {
    outbound({ "the issue's title": title, "its description (the brief)": description });
    return null;
  } catch (e) {
    if (e instanceof OutboundError) return e.message;
    throw e;
  }
}

/** Files a new issue for a ticket where its repo's setting says (team, project, milestone): its title, and the brief
 *  (or `description`) as its description. */
export async function createIssue(c: IssueCtx, ticket: string, o: { description?: string | null } = {}): Promise<issues.TicketIssueRow> {
  const t = mustGet(c.db, ticket);
  const { row, tracker } = trackerFor(c.db, t);
  if (!row.team)
    throw new IssueError(
      `${t.repo}'s tracker files no new issues (no team set): link one that exists (radar issue link ${t.id} <key>), or set one: radar tracker set ${t.repo} --team <${tracker.team}>`,
    );
  const description = o.description ?? t.brief;
  const bad = issueTextProblem(t.title, description);
  if (bad) throw new IssueError(`${bad} Give the issue its own description with --issue-body "…", or link one that exists.`);
  const issue = await tracker.create(
    c,
    { team: row.team, project: row.project, milestone: row.milestone },
    { title: t.title, description },
  );
  return record(c.db, c.actor, t, tracker, issue, "issue_created");
}

/** Marks a ticket's work internal: it has no issue, and its PR opens without one, for the reason given. */
export function exemptIssue(db: Db, actor: Actor, ticket: string, why: string): issues.TicketIssueRow {
  const t = mustGet(db, ticket);
  if (!why.trim()) throw new IssueError('say why the work has no issue: --why "…" (internal tooling, a fix to Radar\'s own setup…)');
  const row: issues.TicketIssueRow = {
    ticket: t.id,
    tracker: repoTracker(db, t.repo)?.tracker.name ?? "",
    key: null,
    url: null,
    title: null,
    closes: 0,
    exempt: why.trim(),
    by: actor,
    at: nowMs(),
  };
  issues.put(db, row);
  event(db, actor, "issue_exempt", t.id, { why: row.exempt });
  return row;
}

export function unlinkIssue(db: Db, actor: Actor, ticket: string): void {
  const was = issues.get(db, ticket);
  if (!was) throw new IssueError(`${ticket} has no issue linked and isn't marked internal`);
  issues.remove(db, ticket);
  event(db, actor, "issue_unlinked", ticket, { key: was.key });
}

/** Queues a change in a tracker unless the same one is already waiting. */
export function enqueue(
  db: Db,
  m: { tracker: string; key: string; action: moves.Action; other?: string | null; why: string; at?: number },
): void {
  if (moves.waiting(db, { tracker: m.tracker, key: m.key, action: m.action, other: m.other ?? null })) return;
  const at = m.at ?? nowMs();
  moves.insert(db, {
    tracker: m.tracker,
    key: m.key,
    action: m.action,
    other: m.other ?? null,
    why: m.why,
    next_at: at,
    created_at: nowMs(),
  });
}

/** Queues the ticket's relations (blocks, parent) to tickets that have issues in the same tracker, as relations
 *  between the issues, each once. */
export function queueRelations(db: Db, ticket: string): void {
  const touching = [...relations.list(db, { src: ticket }), ...relations.list(db, { dst: ticket })];
  for (const r of touching) queueRelation(db, r.src, r.kind, r.dst);
}

/** One relation between tickets, mirrored when both ends have issues in the same tracker. */
export function queueRelation(db: Db, src: string, kind: string, dst: string): void {
  const k = kind === "blocks" ? "blocks" : kind === "parent_of" ? "parent" : null;
  if (!k) return;
  const a = issues.get(db, src);
  const b = issues.get(db, dst);
  if (!a?.key || !b?.key || a.tracker !== b.tracker || a.key === b.key) return;
  if (links.exists(db, { tracker: a.tracker, a: a.key, kind: k, b: b.key })) return;
  enqueue(db, { tracker: a.tracker, key: a.key, action: k, other: b.key, why: `${src} ${kind} ${dst}` });
}

/** Whether `text` already names `key` as a word. */
const names = (text: string, key: string) =>
  new RegExp(`(^|[^A-Za-z0-9-])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "i").test(text);

/** What a PR opening for these tickets says so the repo's tracker links their issues: the issue's key before the
 *  title (when they're for one issue) and a line per issue in the body, closing it on merge or naming it. Refuses when
 *  the repo requires issues and a ticket's own work has none (and isn't marked internal). Records the PR's issues by
 *  its branch, so its opening and its merge move them. */
export function prText(o: PrOpening): { title: string; body: string } {
  const rt = repoTracker(o.db, o.repo.name);
  if (!rt) return { title: o.title, body: o.body };
  const rows = o.tickets.map((t) => ({ t, row: issues.get(o.db, t.id) }));
  const missing = rows.filter(({ t, row }) => !row && needsIssue(o.db, t)).map(({ t }) => t);
  if (missing.length)
    throw new PrError(
      `${o.repo.name} needs every pull request to name its ${rt.tracker.label} issue, and ${missing.map((t) => t.id).join(", ")} ${missing.length === 1 ? "has" : "have"} none. ` +
        `Your lead (today, Radar) links one (radar issue link <ticket> <key>), files one (radar issue create <ticket>) or marks the work internal (radar issue exempt <ticket> --why "…"); then open it again`,
    );
  const named = new Map<string, boolean>();
  for (const { row } of rows)
    if (row?.key && row.tracker === rt.tracker.name) named.set(row.key, (named.get(row.key) ?? false) || row.closes === 1);
  if (!named.size) return { title: o.title, body: o.body };
  const keys = [...named.keys()];
  const only = keys.length === 1 ? (keys[0] as string) : null;
  const title = only && !names(o.title, only) ? titleFor(rt.tracker, only, o.title) : o.title;
  const lines = keys.filter((k) => !names(o.body, k)).map((k) => linkFor(rt.tracker, k, named.get(k) === true));
  const body = lines.length ? `${o.body.trimEnd()}${o.body.trim() ? "\n\n" : ""}${lines.join("\n")}` : o.body;
  prIssues.put(o.db, {
    repo: o.repo.name,
    head: o.head,
    tracker: rt.tracker.name,
    issues: keys.map((key) => ({ key, closes: named.get(key) === true })),
    at: nowMs(),
  });
  return { title, body };
}

/** What `radar show` and the ticket's page say about its issue. */
export function issueFacts(db: Db, t: Ticket): { label: string; text: string; url?: string | null }[] {
  const row = issues.get(db, t.id);
  if (row?.key) return [{ label: "Issue", text: row.title ? `${row.key} ${row.title}` : row.key, url: row.url }];
  if (row?.exempt) return [{ label: "Issue", text: `none: internal work (${row.exempt})` }];
  if (needsIssue(db, t)) return [{ label: "Issue", text: "none yet: its pull request needs one (radar issue link|create|exempt)" }];
  return [];
}

/** Open tickets whose repo requires issues and that have none (nor an exemption), that are their own work. */
export const ticketsWithoutIssue = (db: Db, ids: string[]): Ticket[] =>
  ids.map((id) => getTicket(db, id)).filter((t): t is Ticket => !!t && needsIssue(db, t));
