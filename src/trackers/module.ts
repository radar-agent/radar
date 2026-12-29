// Trackers: the issue tracker each repo's team uses (Linear today; tracker.ts is the contract, index.ts the list), and
// the records tickets link to (docs/plans/linked-work.md). A ticket links any number of issues, each with a kind and a
// role, files one (`radar new --issue`, `radar issue …`), or is marked internal; its PR names its issues in its title
// and body, closing one only as the last open ticket finishing it, and a repo that requires issues gets no PR for its
// own work without one (PR_OPENING). The conductor moves issues as the work does (sync.ts), and workers read their
// ticket's linked records in their prompt (TICKET_CONTEXT) and comment only on those (TOOL_GUARDS). Without this module
// tickets have no linked records, PRs open as written, and its tables stay, unread.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INVARIANT_RULES } from "../audit/invariant.ts";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { HELP_SECTIONS } from "../cli/help.ts";
import { NEW_TICKET_OPTIONS } from "../cli/ticket-options.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { BRIEFING, GLANCE, OPERATING, TICKET_CONTEXT } from "../context/briefing.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import { TOOL_GUARDS } from "../hook/guards.ts";
import { first, NEWS } from "../lead/wake.ts";
import { DEFAULT_DIRS } from "../lib/layers.ts";
import type { Module } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { PR_GAPS, PR_OPENING } from "../prs/prs.ts";
import { TICKET_FACTS } from "../resources/registry.ts";
import { getTicket } from "../tasks/tickets.ts";
import { HELP, NEW_OPTIONS, TRACKER_COMMANDS } from "./cli.ts";
import { epicsWithoutIssue, openFiled, withoutIssue } from "./data/queries.ts";
import * as ticketLinks from "./data/ticket-links.ts";
import { TRACKER_INVARIANTS } from "./invariants.ts";
import {
  issueDraft,
  issueFacts,
  keyInTitle,
  keysIn,
  linkedContext,
  prsWithoutIssue,
  prText,
  repoTracker,
  ticketsWithoutIssue,
  ticketTracker,
} from "./issues.ts";
import { resolvePlace } from "./place.ts";
import { stuckMoves, syncTrackers } from "./sync.ts";

/** How long a change Radar gave up on stays in the lead's briefing. */
const WEEK_MS = 7 * 24 * 3_600_000;

/** What a queued change that failed was trying to do, in words. */
const couldnt = (action: string, key: string, other: string | null): string =>
  action === "blocks" || action === "parent" || action === "related"
    ? `mirror "${key} ${action} ${other}"`
    : action === "place"
      ? `put ${key} in ${other}'s project and milestone`
      : action === "describe"
        ? `rewrite ${key}'s description from its ticket's story`
        : action === "comment"
          ? `add a note from ${other}'s story as a comment on ${key}`
          : action === "duplicate"
            ? `mark ${key} a duplicate of ${other}`
            : `move ${key} to ${action}`;

export default {
  id: "trackers",
  doc: "the issue tracker each repo's team uses: tickets link or file their issues, PRs name them, and they move as the work does",
  register() {
    // Its skill for the lead (defaults/skills/), which goes when the module does.
    DEFAULT_DIRS.add(join(dirname(fileURLToPath(import.meta.url)), "defaults"));
    MODULE_SCHEMA.add(new URL("./data/migrations/", import.meta.url));
    MODULE_COMMANDS.add(...TRACKER_COMMANDS);
    HELP_SECTIONS.add(HELP);
    NEW_TICKET_OPTIONS.add(NEW_OPTIONS);
    PR_OPENING.add(prText);
    PR_GAPS.add((c, rows) => prsWithoutIssue(c.db, rows));
    TICKET_FACTS.add((c, t) => issueFacts(c.db, t));
    TICKET_CONTEXT.add(linkedContext);
    INVARIANT_RULES.add(...TRACKER_INVARIANTS);
    TOOL_GUARDS.add({
      by: "trackers",
      // A worker comments only on the records linked to its own ticket.
      check: (call, c) => {
        const m = /\bradar\s+issue\s+comment\s+["']?([A-Za-z][A-Za-z0-9]{0,9}-\d+)/.exec(String(call.input?.command ?? ""));
        if (!m || !c.ticket || !c.actor.startsWith("agent:worker-")) return null;
        const key = (m[1] as string).toUpperCase();
        return ticketLinks.ofTicket(c.db, c.ticket).some((l) => l.key.toUpperCase() === key)
          ? null
          : `${key} isn't linked to your ticket ${c.ticket}: you may comment only on its own records`;
      },
    });
    CONDUCTOR_JOBS.add({ name: "trackers", run: (c) => syncTrackers(c) });
    OPERATING.add(
      "**Tracker issues.** In a repo with an issue tracker set (`radar tracker`), the team's tracker is the system of record: file each ticket of the repo's own work with its issue. Load the `trackers` skill before you file work there.",
    );
    GLANCE.add(
      '- *Tracker issues* (`trackers`): `radar tracker`, `radar new … --issue <key>|new` or `--internal "why"`, `radar issue link|create|place|exempt|unlink <ticket>`, `radar issue comment <key>`, `radar tracker place --all --dry-run`.',
    );
    BRIEFING.add(({ db }) => {
      const lines: string[] = [];
      for (const t of ticketsWithoutIssue(db, withoutIssue(db))) {
        const rt = repoTracker(db, t.repo);
        // Radar files or links these itself (sync.ts).
        if (rt && (keyInTitle(rt.tracker, t.title) || (rt.row.team && !issueDraft(db, rt.tracker, t).problem))) continue;
        lines.push(`- ${t.id} (${t.repo}) ${first(t.title, 80)}: no issue, and its PR needs one. radar issue link|create|exempt ${t.id}`);
      }
      // Issues Radar filed for open work that nothing names a project for: the person makes one, or a place is set.
      const homeless = openFiled(db, null).filter((id) => {
        const t = getTicket(db, id);
        const rt = t ? ticketTracker(db, t) : null;
        return !!t && !!rt && !resolvePlace(db, t, rt.row).place.project;
      });
      if (homeless.length)
        lines.push(
          `- ${homeless.length} open issue(s) Radar filed have no project to go in (${homeless.slice(0, 5).join(", ")}${homeless.length > 5 ? ", …" : ""}): set their stream's or their own (radar issue place), or ask the person for a project. radar tracker place --all --dry-run lists them`,
        );
      for (const id of epicsWithoutIssue(db)) {
        const t = getTicket(db, id);
        const rt = t ? ticketTracker(db, t) : null;
        const named = t && rt ? keysIn(rt.tracker, `${t.title}\n${t.brief}`) : [];
        if (t && named.length)
          lines.push(
            `- ${t.id} (an epic) ${first(t.title, 80)}: its work has issues but it has none, and it names ${named.join(", ")}. Link it: radar issue link ${t.id} ${named[0]} (or radar issue create ${t.id} if that's another issue)`,
          );
      }
      const since = nowMs() - WEEK_MS;
      for (const m of stuckMoves(db)
        .filter((x) => x.ended === "failed" && (x.ended_at ?? 0) > since)
        .slice(0, 10))
        lines.push(`- ${m.key}: Radar couldn't ${couldnt(m.action, m.key, m.other)}: ${first(m.last_error ?? "", 160)}`);
      return lines.length ? ["", "## Tracker issues", ...lines] : [];
    });
    NEWS.add(
      {
        kind: "issue_sync_failed",
        text: (p) =>
          `Radar couldn't ${couldnt(String(p.action), String(p.key), p.other ? String(p.other) : null)} in ${String(p.tracker)}: ${first(String(p.why ?? ""), 200)}. Do it there by hand, or fix what's wrong (radar tracker)`,
      },
      {
        kind: "issue_description_kept",
        text: (p, e) =>
          `Someone edited the description of ${String(p.key)}, which Radar wrote from ${String(e.ticket)}'s story, so Radar leaves it to them from now on and only comments there. If the story should win, radar issue describe ${String(e.ticket)} --force`,
      },
      {
        kind: "issue_create_failed",
        text: (p, e) =>
          `Radar couldn't file a ${String(p.tracker)} issue for ${String(e.ticket)}: ${first(String(p.why ?? ""), 200)}. radar issue create ${String(e.ticket)}, or link one: radar issue link ${String(e.ticket)} <key>`,
      },
    );
  },
} satisfies Module;
