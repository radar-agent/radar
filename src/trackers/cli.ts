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
import { event } from "../data/db.ts";
import * as repos from "../data/tables/repos.ts";
import { isPerson } from "../lib/actor.ts";
import { getTicket, mustGet, TYPES } from "../tasks/tickets.ts";
import * as moves from "./data/issue-moves.ts";
import { blockingWithoutIssue, epicsWithoutIssue, openFiled } from "./data/queries.ts";
import { KINDS, type Kind, ROLES, type Role } from "./data/ticket-links.ts";
import * as repoTrackers from "./data/tracker-repos.ts";
import * as streamTrackers from "./data/tracker-streams.ts";
import { allTrackers, trackerByName } from "./index.ts";
import {
  commentOn,
  createIssue,
  describeIssue,
  exemptIssue,
  internalOf,
  issueTextProblem,
  keysIn,
  linkIssue,
  linksOf,
  mayFile,
  needsIssue,
  type Placing,
  placeIssue,
  queueRelations,
  repoTracker,
  setRepoTracker,
  setStreamTracker,
  setTicketPlace,
  ticketTracker,
  unlinkIssue,
  unsetRepoTracker,
} from "./issues.ts";
import { resolvePlace } from "./place.ts";
import { stuckMoves } from "./sync.ts";

const where = (r: { team?: string | null; project: string | null; milestone: string | null }) =>
  [r.team, r.project, r.milestone].filter(Boolean).join(" / ");
const labelled = (labels: string[]) => (labels.length ? `  labels ${labels.join(", ")}` : "");
const settingLine = (r: repoTrackers.TrackerRepoRow) =>
  `${r.repo}  ${r.tracker}${r.team ? `  files in ${where(r)}` : "  links only (no team to file in)"}${labelled(r.labels)}${r.required ? "  PRs need an issue" : ""}${r.moves === "tracker" ? "  the tracker moves its issues" : ""}`;
const streamLine = (r: streamTrackers.TrackerStreamRow) =>
  `stream ${r.stream}${r.project ? `  files in ${where(r)}` : ""}${labelled(r.labels)}`;

/** `bug=Bug,task=Feature`: the label each type of ticket gets (an empty name: none). */
const typeLabelsFlag = (v: string | undefined): Record<string, string> | undefined => {
  if (v === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const pair of v
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)) {
    const [type, ...rest] = pair.split("=");
    if (!type || !rest.length || !(TYPES as readonly string[]).includes(type.trim()))
      throw new UsageError(`--type-labels takes type=Label pairs, a type being ${TYPES.join(", ")}: ${pair}`);
    out[type.trim()] = rest.join("=").trim();
  }
  return out;
};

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
  text: { flags: ["project", "milestone", "labels", "type-labels"] },
  group: "trackers",
  flags: ["tracker", "team", "project", "milestone", "labels", "type-labels", "moves", "require", "optional", "stream"],
  help: [
    'radar tracker set <repo> --tracker <name>|none [--team <key>] [--project "…"] [--milestone "…"] [--labels "a,b"]',
    '                  [--type-labels "bug=Bug,task=Feature"] [--require|--optional] [--moves radar|tracker]',
    "                              the tracker the repo's team uses; new issues go in the team (and project and milestone),",
    "                              with the labels; --require: no PR of the repo's own work opens without an issue, unless",
    "                              it's marked internal; --moves tracker: the tracker moves its issues as PRs do, Radar only reads;",
    "                              --type-labels: the label each type of ticket gets, where the tracker has it (bug=Bug,",
    "                              task=Feature, chore=Improvement unless said; bug= for none)",
    'radar tracker set --stream <name> [--project "…"] [--milestone "…"] [--labels "a,b"]',
    "                              issues for the stream's work go in its project and milestone, over its repo's, with its",
    "                              labels beside the repo's: new ones, and at once those Radar filed for its open work (see",
    "                              which first: radar tracker place --all --dry-run); none of them takes it off",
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
      typeLabels: typeLabelsFlag(flag(a, "type-labels")),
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
    'radar new … --issue-team <key> [--issue-project "…"] [--issue-milestone "…"]\n' +
      "                              where its issue goes, over what its parent, stream and repo say; an epic outside any\n" +
      "                              repo with --issue-team is a customer's case, filed in that team",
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
  help: 'radar issue create <ticket> [--body "…"]   file an issue for it where its repo and stream say: its title; its story (radar story), with --body or the brief\'s first paragraph as the summary when the story has none; its requirements; and the brief under Agent notes',
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    mayFile(c.actor);
    const row = await createIssue(c, need(a.pos[0], "a ticket"), { summary: flag(a, "body") ?? null });
    return out(`${row.ticket} → ${row.key} ${row.title ?? ""}${row.url ? `\n${row.url}` : ""}`);
  },
});

const issueDescribe = defineCommand({
  name: "issue describe",
  group: "trackers",
  flags: ["force"],
  help: "radar issue describe <ticket> [--force]   rewrite the description of each issue Radar filed for it from its story now (Radar does this as the story changes); --force writes over a description a person edited, which Radar otherwise leaves to them",
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    mayFile(c.actor);
    const t = mustGet(c.db, need(a.pos[0], "a ticket"));
    const filed = linksOf(c.db, t.id).filter((l) => l.filed);
    if (!filed.length) throw new UsageError(`Radar filed no issue for ${t.id}: it only comments on issues people filed`);
    const said: string[] = [];
    for (const l of filed) {
      const r = await describeIssue(c, t.id, l.key, { force: bool(a, "force") });
      said.push(
        `${l.key}: ${r === "written" ? "description rewritten from the story" : r === "same" ? "already says that" : "a person edited it, so Radar left it (--force writes over it)"}`,
      );
    }
    return out(said.join("\n"));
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

/** One issue's move, in words: "project → Invoicing (from stream billing); milestone → Beta; labels + Bug". */
const placingLine = (p: Placing): string => {
  const parts: string[] = [];
  if (p.change?.project) parts.push(`project → ${p.change.project}${p.from ? ` (from ${p.from})` : ""}`);
  if (p.change?.milestone) parts.push(`milestone → ${p.change.milestone}`);
  const added = [...(p.change?.labels ?? []), ...(p.change?.optional ?? [])];
  if (added.length) parts.push(`labels + ${added.join(", ")}`);
  if (p.kept.length) parts.push(`left as a person set it: ${p.kept.join(", ")}`);
  return `${p.key}  ${parts.join("; ") || "where it belongs"}`;
};

const issuePlace = defineCommand({
  name: "issue place",
  text: { flags: ["project", "milestone", "labels"] },
  group: "trackers",
  flags: ["team", "project", "milestone", "labels"],
  help: [
    'radar issue place <ticket> [--team <key>] [--project "…"] [--milestone "…"] [--labels "a,b"]',
    "                              where the ticket's issue sits, over what its parent, stream, the work it came from and",
    "                              its repo say (none takes one off); its children follow. Without flags: where it goes, and why",
  ],
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    const t = mustGet(c.db, need(a.pos[0], "a ticket"));
    const setting = {
      team: flag(a, "team"),
      project: flag(a, "project"),
      milestone: flag(a, "milestone"),
      labels: listFlag(flag(a, "labels")),
    };
    if (Object.values(setting).some((v) => v !== undefined)) {
      mayFile(c.actor);
      setTicketPlace(c.db, c.actor, t.id, setting);
    }
    const rt = ticketTracker(c.db, t);
    if (!rt) return out(`${t.id} has no tracker: its repo has none set, and it names no team (--team <key>)`);
    const { place, from } = resolvePlace(c.db, t, rt.row);
    const lines = [
      `${t.id} files in ${rt.tracker.label} ${[place.team, place.project, place.milestone].filter(Boolean).join(" / ") || "(no team)"}${from ? `  (project from ${from})` : "  (no project names it)"}`,
      ...(place.labels.length || place.optional.length
        ? [`labels ${[...place.labels, ...place.optional.map((l) => `${l} (if it exists)`)].join(", ")}`]
        : []),
    ];
    for (const l of linksOf(c.db, t.id).filter((x) => x.filed && x.role !== "context"))
      lines.push(`${l.key}: moves there as it changes, unless a person moved it`);
    return out(lines.join("\n"));
  },
});

const trackerPlace = defineCommand({
  name: "tracker place",
  group: "trackers",
  flags: ["all", "dry-run"],
  help: [
    "radar tracker place <ticket>…|--all [--dry-run]",
    "                              put the issues Radar filed for open work where their tickets' places say (project,",
    "                              milestone, labels), mirror their relations, and list work with no project to go in;",
    "                              --dry-run only says what would change. Radar keeps them in step from then on",
  ],
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    mayFile(c.actor);
    const dry = bool(a, "dry-run");
    const ids = bool(a, "all") ? openFiled(c.db, null) : a.pos.map((x) => mustGet(c.db, x).id);
    if (!ids.length) throw new UsageError(bool(a, "all") ? "no open work has an issue Radar filed" : "name a ticket, or --all");
    const moved: string[] = [];
    const homeless: string[] = [];
    let same = 0;
    for (const id of ids)
      for (const l of linksOf(c.db, id).filter((x) => x.filed && x.role !== "context")) {
        try {
          const p = await placeIssue(c, id, l.key, { dry });
          if (!p.want.project) homeless.push(`${l.key}  ${getTicket(c.db, id)?.title ?? ""}`);
          if (p.change || p.kept.length) moved.push(placingLine(p));
          else same++;
        } catch (e) {
          moved.push(`${l.key}  couldn't: ${(e as Error).message.slice(0, 200)}`);
        }
      }
    if (!dry) for (const id of ids) queueRelations(c.db, id);
    const epics = epicsWithoutIssue(c.db);
    const lines = [
      `${dry ? "Would change" : "Changed"} ${moved.filter((x) => !x.includes("couldn't")).length} issue(s); ${same} already where they belong.`,
      ...moved.map((x) => `  ${x}`),
    ];
    if (homeless.length)
      lines.push(
        "",
        `No project names these (set the stream's: radar tracker set --stream <name> --project "…", or the ticket's: radar issue place <ticket> --project "…"):`,
        ...homeless.map((x) => `  ${x}`),
      );
    const named = (id: string): string[] => {
      const t = getTicket(c.db, id);
      const rt = t ? ticketTracker(c.db, t) : null;
      return t && rt ? keysIn(rt.tracker, `${t.title}\n${t.brief}`) : [];
    };
    const toFile = epics.filter((id) => !named(id).length);
    const toLink = epics.filter((id) => named(id).length);
    if (toFile.length) lines.push("", `Epics whose children have issues, filed on Radar's next pass: ${toFile.join(", ")}`);
    const blocking = blockingWithoutIssue(c.db).filter((id) => {
      const t = getTicket(c.db, id);
      return !!t && t.type !== "epic" && !!ticketTracker(c.db, t);
    });
    if (blocking.length)
      lines.push("", `Work that blocks or waits on work with an issue, filed on Radar's next pass: ${blocking.join(", ")}`);
    if (toLink.length)
      lines.push(
        "",
        "Epics whose children have issues, that name an issue already (link it: radar issue link <epic> <key>):",
        ...toLink.map((id) => `  ${id}: ${named(id).join(", ")}`),
      );
    if (!dry) lines.push("", "Their relations (blocks, parent, related) are queued to mirror.");
    return out(lines.join("\n"));
  },
});

const trackerProject = defineCommand({
  name: "tracker project",
  text: { pos: 0, flags: ["about"] },
  group: "trackers",
  flags: ["team", "about", "tracker"],
  help: 'radar tracker project "<name>" --team <key> [--about "…"] [--tracker <name>]   make a project in the tracker (only you: Radar asks)',
  context: { proc: "cli", console: "info" },
  run: async (c, a) => {
    if (!isPerson(c.actor))
      throw new UsageError("making a project in the team's tracker is the person's call: ask them, with the name and why");
    const name = need(a.pos.join(" ").trim() || undefined, "the project's name");
    const team = need(flag(a, "team"), "--team <key>");
    const names = flag(a, "tracker") ? [flag(a, "tracker") as string] : [...new Set(repoTrackers.list(c.db).map((r) => r.tracker))];
    const tracker = names.length === 1 ? trackerByName(names[0] as string) : undefined;
    if (!tracker)
      throw new UsageError(
        `--tracker: ${allTrackers()
          .map((t) => t.name)
          .join(", ")}`,
      );
    if (!tracker.createProject) throw new UsageError(`${tracker.label} can't make projects from Radar: make it there`);
    const p = await tracker.createProject(c, { name, team, about: flag(a, "about") ?? null });
    event(c.db, c.actor, "tracker_project_created", null, { tracker: tracker.name, name: p.name, team });
    return out(`made ${p.name}${p.url ? ` ${p.url}` : ""}`);
  },
});

export const TRACKER_COMMANDS: Command[] = [
  trackerList,
  trackerSet,
  trackerPlace,
  trackerProject,
  issuePlace,
  issueShow,
  issueLink,
  issueCreate,
  issueDescribe,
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

/** `radar new`'s --issue, --issue-body, --internal and the issue's place (--issue-team, --issue-project,
 *  --issue-milestone). In a repo that requires issues, the lead's and the person's own work gets one filed when it names
 *  none (where the repo says); a worker's proposal waits for the lead. Work outside a repo files its issue only when it
 *  names a team (a customer's case). */
export const NEW_OPTIONS: NewTicketOption = {
  text: ["issue-body", "internal", "issue-project", "issue-milestone"],
  flags: {
    issue: Type.String({ description: "Its tracker issue: a key (ENG-123) or link to link it to, or new to file one." }),
    "issue-body": Type.String({ description: "For an issue Radar files: its summary for people (default: the brief's first paragraph)." }),
    internal: Type.String({ description: "Internal work, with no tracker issue: say why." }),
    "issue-team": Type.String({
      description: "The team its issue goes in, over its repo's (work outside a repo: the only way it gets one).",
    }),
    "issue-project": Type.String({ description: "The project its issue goes in, over its parent's, stream's and repo's." }),
    "issue-milestone": Type.String({ description: "A milestone of that project (made when it doesn't exist yet)." }),
  },
  check(c, a, input) {
    const issue = flag(a, "issue");
    const internal = flag(a, "internal");
    const body = flag(a, "issue-body");
    const team = flag(a, "issue-team");
    if ((team ?? flag(a, "issue-project") ?? flag(a, "issue-milestone")) !== undefined && !canFile(c.actor))
      throw new UsageError("where an issue goes is your lead's call (today, Radar): say in the brief where it belongs");
    if (team?.trim() && !repoOf(c, input)) {
      if (internal !== undefined) throw new UsageError("--issue-team files an issue: not with --internal");
      return;
    }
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
    const place = { team: flag(a, "issue-team"), project: flag(a, "issue-project"), milestone: flag(a, "issue-milestone") };
    if (Object.values(place).some((v) => v !== undefined)) setTicketPlace(c.db, c.actor, id, place);
    if (internal !== undefined) {
      exemptIssue(c.db, c.actor, id, internal);
      return [`${id} is internal work, with no tracker issue`];
    }
    const ticket = mustGet(c.db, id);
    const rt = ticketTracker(c.db, ticket);
    if (!rt) return [];
    const said = (r: { key: string | null; url: string | null }) => [`${id} → ${r.key}${r.url ? ` ${r.url}` : ""}`];
    // Work outside a repo that names a team (a customer's case) files its issue there.
    if (!ticket.repo && place.team?.trim() && (issue === undefined || issue === "new"))
      return said(await createIssue(c, id, { summary: flag(a, "issue-body") ?? null }));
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
