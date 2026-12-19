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
import { PR_OPENING } from "../prs/prs.ts";
import { TICKET_FACTS } from "../resources/registry.ts";
import { HELP, NEW_OPTIONS, TRACKER_COMMANDS } from "./cli.ts";
import { withoutIssue } from "./data/queries.ts";
import * as ticketLinks from "./data/ticket-links.ts";
import { TRACKER_INVARIANTS } from "./invariants.ts";
import { issueDraft, issueFacts, keyInTitle, linkedContext, prText, repoTracker, ticketsWithoutIssue } from "./issues.ts";
import { stuckMoves, syncTrackers } from "./sync.ts";

/** How long a change Radar gave up on stays in the lead's briefing. */
const WEEK_MS = 7 * 24 * 3_600_000;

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
      '- *Tracker issues* (`trackers`): `radar tracker`, `radar new … --issue <key>|new` or `--internal "why"`, `radar issue link|create|exempt|unlink <ticket>`, `radar issue comment <key>`.',
    );
    BRIEFING.add(({ db }) => {
      const lines: string[] = [];
      for (const t of ticketsWithoutIssue(db, withoutIssue(db))) {
        const rt = repoTracker(db, t.repo);
        // Radar files or links these itself (sync.ts).
        if (rt && (keyInTitle(rt.tracker, t.title) || (rt.row.team && !issueDraft(rt.tracker, t).problem))) continue;
        lines.push(`- ${t.id} (${t.repo}) ${first(t.title, 80)}: no issue, and its PR needs one. radar issue link|create|exempt ${t.id}`);
      }
      const since = nowMs() - WEEK_MS;
      for (const m of stuckMoves(db)
        .filter((x) => x.ended === "failed" && (x.ended_at ?? 0) > since)
        .slice(0, 10))
        lines.push(
          `- ${m.key}: Radar couldn't ${m.action === "blocks" || m.action === "parent" ? `mirror "${m.action} ${m.other}"` : `move it to ${m.action}`}: ${first(m.last_error ?? "", 160)}`,
        );
      return lines.length ? ["", "## Tracker issues", ...lines] : [];
    });
    NEWS.add(
      {
        kind: "issue_sync_failed",
        text: (p) =>
          `Radar couldn't ${p.action === "blocks" || p.action === "parent" ? `mirror "${String(p.key)} ${String(p.action)} ${String(p.other)}"` : `move ${String(p.key)} to ${String(p.action)}`} in ${String(p.tracker)}: ${first(String(p.why ?? ""), 200)}. Do it there by hand, or fix what's wrong (radar tracker)`,
      },
      {
        kind: "issue_create_failed",
        text: (p, e) =>
          `Radar couldn't file a ${String(p.tracker)} issue for ${String(e.ticket)}: ${first(String(p.why ?? ""), 200)}. radar issue create ${String(e.ticket)}, or link one: radar issue link ${String(e.ticket)} <key>`,
      },
    );
  },
} satisfies Module;
