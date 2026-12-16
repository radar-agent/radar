// `radar tracker`: which issue tracker each repo's team uses, where new issues go and whether PRs must name one.
// `radar issue …`: a ticket's issue: shown, linked, filed, marked internal or unlinked. Also `radar new`'s --issue and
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
import * as repoTrackers from "./data/tracker-repos.ts";
import { allTrackers } from "./index.ts";
import {
  createIssue,
  exemptIssue,
  issueOf,
  issueTextProblem,
  linkIssue,
  mayFile,
  needsIssue,
  repoTracker,
  setRepoTracker,
  unlinkIssue,
  unsetRepoTracker,
} from "./issues.ts";
import { stuckMoves } from "./sync.ts";

const settingLine = (r: repoTrackers.TrackerRepoRow) =>
  `${r.repo}  ${r.tracker}${r.team ? `  files in ${[r.team, r.project, r.milestone].filter(Boolean).join(" / ")}` : "  links only (no team to file in)"}${r.required ? "  PRs need an issue" : ""}`;

const trackerList = defineCommand({
  name: "tracker",
  aliases: ["trackers"],
  group: "trackers",
  flags: [],
  help: "radar tracker                 each repo's issue tracker, where new issues go, and changes to it still waiting or given up",
  context: { proc: "cli" },
  run: (c) => {
    const rows = repoTrackers.list(c.db);
    const lines = rows.length ? rows.map(settingLine) : ["No repo has a tracker yet: radar tracker set <repo> --tracker <name> …"];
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
  text: { flags: ["project", "milestone"] },
  group: "trackers",
  flags: ["tracker", "team", "project", "milestone", "require", "optional"],
  help: [
    'radar tracker set <repo> --tracker <name>|none [--team <key>] [--project "…"] [--milestone "…"] [--require|--optional]',
    "                              the tracker the repo's team uses; new issues go in the team (and project and milestone);",
    "                              --require: no PR of the repo's own work opens without an issue, unless it's marked internal",
  ],
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const repo = need(a.pos[0], "a repo");
    mayFile(c.actor);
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
    const row = setRepoTracker(c.db, c.actor, repo, {
      tracker: name,
      team: flag(a, "team"),
      project: flag(a, "project"),
      milestone: flag(a, "milestone"),
      required: bool(a, "require") ? true : bool(a, "optional") ? false : undefined,
    });
    return out(settingLine(row));
  },
});

const issueShow = defineCommand({
  name: "issue",
  aliases: ["issues"],
  group: "trackers",
  flags: [],
  help: [
    "radar issue <ticket>          the ticket's tracker issue, read from the tracker now (its state, parent and children)",
    'radar new … --issue <key>|new [--issue-body "…"]   link the ticket to an issue, or file one (title and brief) where its repo says',
    'radar new … --internal "why"  internal work: no issue, and its PR opens without one',
  ],
  context: { proc: "cli" },
  run: async (c, a) => {
    const t = mustGet(c.db, need(a.pos[0], "a ticket"));
    const row = issueOf(c.db, t.id);
    if (!row)
      return out(
        needsIssue(c.db, t)
          ? `${t.id} has no issue, and ${t.repo} requires one: radar issue link ${t.id} <key>, radar issue create ${t.id}, or radar issue exempt ${t.id} --why "…"`
          : `${t.id} has no issue`,
      );
    if (!row.key) return out(`${t.id} is internal work, with no issue: ${row.exempt}`);
    const rt = repoTracker(c.db, t.repo);
    const lines = [
      `${row.key}  ${row.title ?? ""}`,
      row.url ?? "",
      row.closes ? "its PR closes it on merge" : "its PR names it; it closes once its children are done",
    ];
    if (rt && rt.tracker.name === row.tracker) {
      const now = await rt.tracker.lookup(c, row.key);
      lines.push(`state ${now.state}${now.parent ? ` · parent ${now.parent}` : ""}`);
      if (now.children.length) lines.push(`children: ${now.children.map((x) => `${x.key}${x.finished ? " (finished)" : ""}`).join(", ")}`);
    }
    return out(lines.filter(Boolean).join("\n"));
  },
});

const issueLink = defineCommand({
  name: "issue link",
  group: "trackers",
  flags: [],
  help: "radar issue link <ticket> <key|url>   link a ticket to an issue that exists; its PR names it in its title and closes it",
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    mayFile(c.actor);
    const row = await linkIssue(c, need(a.pos[0], "a ticket"), need(a.pos[1], "the issue's key or link"));
    return out(`${row.ticket} → ${row.key} ${row.title ?? ""}${row.url ? `\n${row.url}` : ""}`);
  },
});

const issueCreate = defineCommand({
  name: "issue create",
  group: "trackers",
  flags: ["body"],
  help: 'radar issue create <ticket> [--body "…"]   file an issue for it where its repo says (its title; the brief, or --body, as the description)',
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    mayFile(c.actor);
    const row = await createIssue(c, need(a.pos[0], "a ticket"), { description: flag(a, "body") ?? null });
    return out(`${row.ticket} → ${row.key} ${row.title ?? ""}${row.url ? `\n${row.url}` : ""}`);
  },
});

const issueExempt = defineCommand({
  name: "issue exempt",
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
  help: "radar issue unlink <ticket>   forget its issue (or that it's internal)",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    mayFile(c.actor);
    const id = need(a.pos[0], "a ticket");
    unlinkIssue(c.db, c.actor, id);
    return out(`${id} has no issue now`);
  },
});

export const TRACKER_COMMANDS: Command[] = [trackerList, trackerSet, issueShow, issueLink, issueCreate, issueExempt, issueUnlink];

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
    "issue-body": Type.String({ description: "With issue new: the issue's description (default: the brief)." }),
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
    const bad = issueTextProblem(String(input.title ?? ""), body ?? String(input.brief ?? ""));
    if (bad)
      throw new UsageError(
        `${rt.row.repo} files a ${rt.tracker.label} issue for this: ${bad} Give the issue its own description with --issue-body "…"`,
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
      return said(await createIssue(c, id, { description: flag(a, "issue-body") ?? null }));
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
