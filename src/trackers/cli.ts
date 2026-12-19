// `radar tracker`: which issue tracker each repo's team uses, where new issues go and whether PRs must name one.
// `radar issue …`: a ticket's linked issues: shown, linked, filed, marked internal, unlinked or commented on. Also `radar new`'s --issue and
// --internal (NEW_TICKET_OPTIONS), which do the same as the ticket is filed.

import { Type } from "typebox";
import { bool, flag, need, UsageError } from "../cli/args.ts";
import { type Command, defineCommand } from "../cli/command.ts";
import type { Section } from "../cli/help.ts";
import { out } from "../cli/output.ts";
import type { NewTicketOption } from "../cli/ticket-options.ts";
import type { Db } from "../data/db.ts";
import * as repos from "../data/tables/repos.ts";
import { getTicket, mustGet } from "../tasks/tickets.ts";
import * as moves from "./data/issue-moves.ts";
import { KINDS, type Kind, ROLES, type Role } from "./data/ticket-links.ts";
import * as repoTrackers from "./data/tracker-repos.ts";
import * as streamTrackers from "./data/tracker-streams.ts";
import { allTrackers, trackerByName } from "./index.ts";
import {
  commentOn,
  createIssue,
  exemptIssue,
  internalOf,
  issueTextProblem,
  linkIssue,
  linksOf,
  mayFile,
  needsIssue,
  repoTracker,
  setRepoTracker,
  setStreamTracker,
  unlinkIssue,
  unsetRepoTracker,
} from "./issues.ts";
import { stuckMoves } from "./sync.ts";

const where = (r: { team?: string | null; project: string | null; milestone: string | null }) =>
  [r.team, r.project, r.milestone].filter(Boolean).join(" / ");
const labelled = (labels: string[]) => (labels.length ? `  labels ${labels.join(", ")}` : "");
const settingLine = (r: repoTrackers.TrackerRepoRow) =>
  `${r.repo}  ${r.tracker}${r.team ? `  files in ${where(r)}` : "  links only (no team to file in)"}${labelled(r.labels)}${r.required ? "  PRs need an issue" : ""}${r.moves === "tracker" ? "  the tracker moves its issues" : ""}`;
const streamLine = (r: streamTrackers.TrackerStreamRow) =>
  `stream ${r.stream}${r.project ? `  files in ${where(r)}` : ""}${labelled(r.labels)}`;

/** A comma-separated list flag: undefined when not given, [] for "" or none. */
const listFlag = (v: string | undefined): string[] | undefined =>
  v === undefined
    ? undefined
    : v === "none"
      ? []
      : v
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);

const trackerList = defineCommand({
  name: "tracker",
  aliases: ["trackers"],
  group: "trackers",
  flags: [],
  help: "radar tracker                 each repo's issue tracker, where new issues go (per repo and per stream), and changes still waiting or given up",
  context: { proc: "cli" },
  run: (c) => {
    const rows = repoTrackers.list(c.db);
    const lines = rows.length ? rows.map(settingLine) : ["No repo has a tracker yet: radar tracker set <repo> --tracker <name> …"];
    lines.push(...streamTrackers.list(c.db).map(streamLine));
    lines.push(
      "",
      `Trackers: ${allTrackers()
        .map((t) => `${t.name} (${t.label})`)
        .join(", ")}`,
    );
    const waiting = moves.list(c.db, { ended: null }).length;
    if (waiting) lines.push(`${waiting} change(s) to make in trackers, waiting their turn`);
    const stuck = stuckMoves(c.db);
    if (stuck.length)
      lines.push(
        "",
        "Not gone through:",
        ...stuck
          .slice(0, 20)
          .map(
            (m) =>
              `  ${m.key} ${m.action}${m.other ? ` ${m.other}` : ""}: ${m.ended === "failed" ? "given up" : `try ${m.tries}`}: ${m.last_error ?? ""}`,
          ),
      );
    return out(lines.join("\n"));
  },
});

const trackerSet = defineCommand({
  name: "tracker set",
  text: { flags: ["project", "milestone", "labels"] },
  group: "trackers",
  flags: ["tracker", "team", "project", "milestone", "labels", "moves", "require", "optional", "stream"],
  help: [
    'radar tracker set <repo> --tracker <name>|none [--team <key>] [--project "…"] [--milestone "…"] [--labels "a,b"]',
    "                  [--require|--optional] [--moves radar|tracker]",
    "                              the tracker the repo's team uses; new issues go in the team (and project and milestone),",
    "                              with the labels; --require: no PR of the repo's own work opens without an issue, unless",
    "                              it's marked internal; --moves tracker: the tracker moves its issues as PRs do, Radar only reads",
    'radar tracker set --stream <name> [--project "…"] [--milestone "…"] [--labels "a,b"]',
    "                              new issues for the stream's work go in its project and milestone, over its repo's, with its",
    "                              labels beside the repo's; none of them takes it off",
  ],
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    mayFile(c.actor);
    const stream = flag(a, "stream");
    if (stream !== undefined) {
      if (a.pos[0] || flag(a, "tracker") || flag(a, "team") || bool(a, "require") || bool(a, "optional") || flag(a, "moves"))
        throw new UsageError("--stream sets only --project, --milestone and --labels: the tracker, team and the rest are the repo's");
      const row = setStreamTracker(c.db, c.actor, stream, {
        project: flag(a, "project"),
        milestone: flag(a, "milestone"),
        labels: listFlag(flag(a, "labels")),
      });
      return out(row ? streamLine(row) : `stream ${stream} files where its repos say`);
    }
    const repo = need(a.pos[0], "a repo (or --stream <name>)");
    const name = flag(a, "tracker") ?? repoTrackers.get(c.db, repo)?.tracker;
    if (!name)
      throw new UsageError(
        `--tracker: ${allTrackers()
          .map((t) => t.name)
          .join(", ")}, or none`,
      );
    if (name === "none") {
      unsetRepoTracker(c.db, c.actor, repo);
      return out(`${repo} has no tracker now`);
    }
    if (bool(a, "require") && bool(a, "optional")) throw new UsageError("--require or --optional, not both");
    const m = flag(a, "moves");
    if (m !== undefined && m !== "radar" && m !== "tracker")
      throw new UsageError("--moves radar (Radar moves its issues) or tracker (it moves them itself)");
    const row = setRepoTracker(c.db, c.actor, repo, {
      tracker: name,
      team: flag(a, "team"),
      project: flag(a, "project"),
      milestone: flag(a, "milestone"),
      labels: listFlag(flag(a, "labels")),
      required: bool(a, "require") ? true : bool(a, "optional") ? false : undefined,
      moves: m,
    });
    return out(settingLine(row));
  },
});

/** The ticket a worker is on, from its run's environment; null for the lead, the person and anyone else. */
const ownTicket = (): string | null => (process.env.RADAR_EPOCH && process.env.RADAR_TICKET ? process.env.RADAR_TICKET : null);

const issueShow = defineCommand({
  name: "issue",
  aliases: ["issues"],
  group: "trackers",
  flags: [],
  help: [
    "radar issue [<ticket>]        the ticket's linked records (a worker's own by default), read from their trackers now:",
    "                              state, parent, children, description and latest comments",
    'radar new … --issue <key>|new [--issue-body "…"]   link the ticket to an issue, or file one where its repo says',
    'radar new … --internal "why"  internal work: no issue, and its PR opens without one',
  ],
  context: { proc: "cli" },
  run: async (c, a) => {
    const t = mustGet(c.db, need(a.pos[0] ?? ownTicket() ?? undefined, "a ticket"));
    const own = linksOf(c.db, t.id);
    if (!own.length) {
      const why = internalOf(c.db, t.id)?.why;
      if (why) return out(`${t.id} is internal work, with no issue: ${why}`);
      return out(
        needsIssue(c.db, t)
          ? `${t.id} has no issue, and ${t.repo} requires one: radar issue link ${t.id} <key>, radar issue create ${t.id}, or radar issue exempt ${t.id} --why "…"`
          : `${t.id} has no linked records`,
      );
    }
    const blocks: string[] = [];
    for (const l of own) {
      const lines = [
        `${l.key}  ${l.title ?? ""}`,
        `${l.kind}; ${l.role === "finishes" ? "this work finishes it" : l.role === "part-of" ? "this work is part of it" : "context"}`,
        l.url ?? "",
      ];
      const tracker = trackerByName(l.service);
      try {
        if (!tracker) throw new Error(`no tracker called ${l.service}`);
        const now = await tracker.lookup(c, l.key);
        lines.push(`state ${now.state}${now.parent ? ` · parent ${now.parent}` : ""}`);
        if (now.children.length) lines.push(`children: ${now.children.map((x) => `${x.key} (${x.state})`).join(", ")}`);
        if (now.description.trim()) lines.push("", now.description.trim());
        for (const x of now.comments) lines.push("", `${x.who}: ${x.text.trim()}`);
      } catch (e) {
        lines.push(`couldn't read it now (${(e as Error).message.slice(0, 160)})${l.snapshot ? "; as last read:" : ""}`);
        if (l.snapshot) lines.push("", l.snapshot);
      }
      blocks.push(lines.filter((x, i) => x || i > 2).join("\n"));
    }
    return out(blocks.join("\n\n---\n\n"));
  },
});

const oneOf = <T extends string>(v: string | undefined, all: readonly T[], what: string): T | undefined => {
  if (v === undefined) return undefined;
  if (!(all as readonly string[]).includes(v)) throw new UsageError(`--${what}: ${all.join(", ")}`);
  return v as T;
};

const issueLink = defineCommand({
  name: "issue link",
  group: "trackers",
  flags: ["role", "kind", "service"],
  help: [
    "radar issue link <ticket> <key|url> [--role finishes|part-of|context] [--kind work-item|case|…] [--service <tracker>]",
    "                              link a ticket to an issue that exists (it may link several); its PR names the ones its",
    "                              work finishes or is part of, and closes one when it's the last open ticket finishing it",
  ],
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    mayFile(c.actor);
    const row = await linkIssue(c, need(a.pos[0], "a ticket"), need(a.pos[1], "the issue's key or link"), {
      role: oneOf<Role>(flag(a, "role"), ROLES, "role"),
      kind: oneOf<Kind>(flag(a, "kind"), KINDS, "kind"),
      service: flag(a, "service"),
    });
    return out(`${row.ticket} → ${row.key} ${row.title ?? ""} (${row.kind}, ${row.role})${row.url ? `\n${row.url}` : ""}`);
  },
});

const issueCreate = defineCommand({
  name: "issue create",
  text: { flags: ["body"] },
  group: "trackers",
  flags: ["body"],
  help: 'radar issue create <ticket> [--body "…"]   file an issue for it where its repo and stream say: its title; a summary for people (--body, or the brief\'s first paragraph), what done looks like, and the brief under Agent notes',
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    mayFile(c.actor);
    const row = await createIssue(c, need(a.pos[0], "a ticket"), { summary: flag(a, "body") ?? null });
    return out(`${row.ticket} → ${row.key} ${row.title ?? ""}${row.url ? `\n${row.url}` : ""}`);
  },
});

const issueExempt = defineCommand({
  name: "issue exempt",
  text: { flags: ["why"] },
  group: "trackers",
  flags: ["why"],
  help: 'radar issue exempt <ticket> --why "…"   internal work: it has no issue, and its PR opens without one',
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    mayFile(c.actor);
    const row = exemptIssue(c.db, c.actor, need(a.pos[0], "a ticket"), need(flag(a, "why"), '--why "…"'));
    return out(`${row.ticket} is internal work, with no issue`);
  },
});

const issueUnlink = defineCommand({
  name: "issue unlink",
  group: "trackers",
  flags: [],
  help: "radar issue unlink <ticket> [<key>]   forget one linked issue, or all of them (and that it's internal)",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    mayFile(c.actor);
    const id = need(a.pos[0], "a ticket");
    unlinkIssue(c.db, c.actor, id, a.pos[1]);
    return out(a.pos[1] ? `${id} isn't linked to ${a.pos[1]} now` : `${id} has no issue now`);
  },
});

const issueComment = defineCommand({
  name: "issue comment",
  text: { pos: 1 },
  group: "trackers",
  flags: [],
  help: "radar issue comment <key> \"…\"   add a comment to a linked issue, through Radar's credential (a worker: only its own ticket's)",
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    const own = ownTicket();
    if (!own) mayFile(c.actor);
    const l = await commentOn(c, need(a.pos[0], "the issue's key"), need(a.pos.slice(1).join(" "), "the comment"), { ownTicket: own });
    return out(`commented on ${l.key}`);
  },
});

export const TRACKER_COMMANDS: Command[] = [
  trackerList,
  trackerSet,
  issueShow,
  issueLink,
  issueCreate,
  issueExempt,
  issueUnlink,
  issueComment,
];

export const HELP: Section = {
  id: "trackers",
  title: "trackers (the issue tracker each repo's team uses: PRs name the issue, and it moves as the work does)",
  entries: [],
  after: "tickets",
};

const repoOf = (c: { db: Db }, input: Record<string, unknown>): string | null => {
  if (typeof input.repo === "string" && input.repo !== "none") return repos.exists(c.db, { name: input.repo }) ? input.repo : null;
  const from = typeof input.discovered_from === "string" ? getTicket(c.db, input.discovered_from) : null;
  return input.repo === undefined && input.role === undefined ? (from?.repo ?? null) : null;
};

/** `radar new`'s --issue, --issue-body and --internal. In a repo that requires issues, the lead's and the person's own
 *  work gets one filed when it names none (where the repo says); a worker's proposal waits for the lead. */
export const NEW_OPTIONS: NewTicketOption = {
  text: ["issue-body", "internal"],
  flags: {
    issue: Type.String({ description: "Its tracker issue: a key (ENG-123) or link to link it to, or new to file one." }),
    "issue-body": Type.String({ description: "For an issue Radar files: its summary for people (default: the brief's first paragraph)." }),
    internal: Type.String({ description: "Internal work, with no tracker issue: say why." }),
  },
  check(c, a, input) {
    const issue = flag(a, "issue");
    const internal = flag(a, "internal");
    const body = flag(a, "issue-body");
    if (issue !== undefined && internal !== undefined) throw new UsageError("--issue or --internal, not both");
    if (internal !== undefined && !internal.trim()) throw new UsageError('--internal "why it has no issue"');
    if (internal !== undefined && !canFile(c.actor))
      throw new UsageError("whether work needs no issue is your lead's call (today, Radar): say why in the brief");
    if (body !== undefined && ((issue !== undefined && issue !== "new") || internal !== undefined))
      throw new UsageError("--issue-body is the description of an issue Radar files: --issue new, or one the repo requires");
    if (internal !== undefined) return;
    const repo = repoOf(c, input);
    const rt = repoTracker(c.db, repo);
    if (issue !== undefined && !rt)
      throw new UsageError("--issue: the ticket's repo has no tracker (radar tracker set <repo> --tracker <name> …)");
    if (!rt) return;
    if (issue !== undefined && issue !== "new") {
      if (!rt.tracker.parse(issue)) throw new UsageError(`--issue ${issue} isn't a ${rt.tracker.label} issue's key or link, or new`);
      return;
    }
    // A new issue: asked for, or the repo requires one for its own work and the filer queues work (a worker's
    // proposal waits for its lead).
    if (issue === "new" && !canFile(c.actor))
      throw new UsageError("filing a tracker issue is your lead's (today, Radar): say in the brief that the work needs one");
    if (issue === undefined && !(rt.row.required && input.type !== "epic" && canFile(c.actor))) return;
    if (!rt.row.team)
      throw new UsageError(
        `${rt.row.repo}'s tracker has no team to file a ${rt.tracker.label} issue in: --issue <key> to link one that exists, --internal "why" for internal work, or radar tracker set ${rt.row.repo} --team <${rt.tracker.team}>`,
      );
    const bad = issueTextProblem(
      String(input.title ?? ""),
      body ??
        String(input.brief ?? "")
          .trim()
          .split(/\n\s*\n/)[0] ??
        "",
    );
    if (bad)
      throw new UsageError(
        `${rt.row.repo} files a ${rt.tracker.label} issue for this: ${bad} Give the issue its own summary with --issue-body "…"`,
      );
  },
  async filed(c, t, a) {
    const id = String(t.id);
    const issue = flag(a, "issue");
    const internal = flag(a, "internal");
    if (internal !== undefined) {
      exemptIssue(c.db, c.actor, id, internal);
      return [`${id} is internal work, with no tracker issue`];
    }
    const ticket = mustGet(c.db, id);
    const rt = repoTracker(c.db, ticket.repo);
    if (!rt) return [];
    const said = (r: { key: string | null; url: string | null }) => [`${id} → ${r.key}${r.url ? ` ${r.url}` : ""}`];
    if (issue !== undefined && issue !== "new") return said(await linkIssue(c, id, issue));
    // Filed: asked for, or the repo requires one for work its filer can queue (a worker's proposal waits for the lead).
    if (issue === "new" || (needsIssue(c.db, ticket) && rt.row.team && canFile(c.actor)))
      return said(await createIssue(c, id, { summary: flag(a, "issue-body") ?? null }));
    return [];
  },
};

function canFile(actor: string): boolean {
  try {
    mayFile(actor);
    return true;
  } catch {
    return false;
  }
}
