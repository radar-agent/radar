// Trackers: the issue tracker each repo's team uses (Linear today; tracker.ts is the contract, index.ts the list). A
// ticket links to its issue or files one (`radar new --issue`, `radar issue …`), or is marked internal; its PR names the
// issue in its title and closes it in its body, and a repo that requires issues gets no PR for its own work without
// one (PR_OPENING). The conductor moves issues as the work does: In Review when the PR opens, Done when it merges, a
// parent once every child is done, and mirrors blocking and parent relations (sync.ts). Without this module tickets
// have no issues, PRs open as written, and its tables stay, unread.

import { MODULE_COMMANDS } from "../cli/command.ts";
import { HELP_SECTIONS } from "../cli/help.ts";
import { NEW_TICKET_OPTIONS } from "../cli/ticket-options.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { BRIEFING, GLANCE, OPERATING } from "../context/briefing.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import { first, NEWS } from "../lead/wake.ts";
import type { Module } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { PR_OPENING } from "../prs/prs.ts";
import { TICKET_FACTS } from "../resources/registry.ts";
import { HELP, NEW_OPTIONS, TRACKER_COMMANDS } from "./cli.ts";
import { withoutIssue } from "./data/queries.ts";
import { TRACKERS_MIGRATIONS } from "./data/schema.ts";
import { issueFacts, issueTextProblem, prText, repoTracker, ticketsWithoutIssue } from "./issues.ts";
import { stuckMoves, syncTrackers } from "./sync.ts";

/** How long a change Radar gave up on stays in the lead's briefing. */
const WEEK_MS = 7 * 24 * 3_600_000;

const MANUAL =
  "**Tracker issues.** A repo whose team tracks work in an issue tracker has it set (`radar tracker` lists them). There, the team's tracker is the system of record: file each ticket of the repo's own work with its issue. `radar new … --issue ENG-123` links one that exists (its key or link); in a repo that requires issues and has a team to file in, `radar new` files one itself (the title, and the brief as its description, so write the brief without Radar's ids, or give `--issue-body \"…\"`); `--issue new` files one in a repo that doesn't require them. Work that isn't the team's to track (Radar's own setup, an experiment) is `--internal \"why\"`. Order work with `--blocked-by` and `--parent` as always: the issues get the same relations. Fix a ticket's issue later with `radar issue link|create|exempt|unlink <ticket>`. Its PR then names the issue in its title (`ENG-123: …`) and closes it in its body (`Closes ENG-123`), or only names an issue that has children (`Part of ENG-100`); a PR in a repo that requires issues doesn't open without one. Radar moves the issue to In Review when the PR opens and to Done when it merges, and closes a parent issue once every child is done, never before: a customer-facing issue stays open until all its work is. Radar's ids never go into an issue, as into a PR.";

export default {
  id: "trackers",
  doc: "the issue tracker each repo's team uses: tickets link or file their issues, PRs name them, and they move as the work does",
  register() {
    MODULE_SCHEMA.add(TRACKERS_MIGRATIONS);
    MODULE_COMMANDS.add(...TRACKER_COMMANDS);
    HELP_SECTIONS.add(HELP);
    NEW_TICKET_OPTIONS.add(NEW_OPTIONS);
    PR_OPENING.add(prText);
    TICKET_FACTS.add((c, t) => issueFacts(c.db, t));
    CONDUCTOR_JOBS.add({ name: "trackers", run: (c) => syncTrackers(c) });
    OPERATING.add(MANUAL);
    GLANCE.add(
      '- *Tracker issues*: `radar tracker` (each repo\'s tracker), `radar tracker set <repo> --tracker <name>|none [--team <key>] [--project "…"] [--milestone "…"] [--require|--optional]`; `radar new … --issue <key>|new` or `--internal "why"`; `radar issue <ticket>`, `radar issue link <ticket> <key>`, `radar issue create <ticket> [--body "…"]`, `radar issue exempt <ticket> --why "…"`, `radar issue unlink <ticket>`.',
    );
    BRIEFING.add(({ db }) => {
      const lines: string[] = [];
      for (const t of ticketsWithoutIssue(db, withoutIssue(db))) {
        const rt = repoTracker(db, t.repo);
        if (rt?.row.team && !issueTextProblem(t.title, t.brief)) continue; // Radar files these itself (sync.ts).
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
