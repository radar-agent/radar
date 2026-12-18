// Meetings and messages in: the meeting pipeline (notes and transcripts become commitments, decisions and what was
// learned) and the inbound one (messages from services, news for the lead or triaged), the conductor's ingest tab that
// reads them, `radar ingest`, the web UI's file drop, and the lead's line on meetings read.

import { INVARIANT_RULES } from "../audit/invariant.ts";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { HELP_SECTIONS } from "../cli/help.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { BRIEFING, GLANCE } from "../context/briefing.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import * as sources from "../data/tables/sources.ts";
import { JOB_TABS } from "../herdr/session.ts";
import type { Module } from "../lib/modules.ts";
import { ago, nowMs } from "../lib/time.ts";
import { EVENT_TYPES } from "../nodes/events.ts";
import { PIPELINES } from "../pipelines/pipelines.ts";
import { STAGES } from "../tasks/stages.ts";
import { UI_ROUTES } from "../ui/routes.ts";
import { COMMANDS, HELP } from "./cli.ts";
import { INBOUND_EVENT } from "./event-types.ts";
import { inbound, readyToTriage } from "./inbound.ts";
import { dropsReady, ingest, unread } from "./ingest.ts";
import { INGEST_INVARIANTS } from "./invariants.ts";
import { INGEST_STAGES } from "./stages.ts";
import { ROUTES } from "./web.ts";

/** A started ingest tab younger than this is still reading: another isn't opened beside it. */
const RUNNING_MS = 30 * 60_000;

export default {
  id: "ingest",
  doc: "meetings and messages in: what they promise, decide and teach, read in a tab of its own",
  register() {
    MODULE_SCHEMA.add(new URL("./data/migrations/", import.meta.url));
    INVARIANT_RULES.add(...INGEST_INVARIANTS);
    STAGES.add(...INGEST_STAGES);
    EVENT_TYPES.add(INBOUND_EVENT);
    PIPELINES.add((c) => {
      const ic = (actor: string) => ({ db: c.db, home: c.home, cfg: c.cfg, log: c.log, actor });
      return {
        meeting: (m) => ingest(ic("agent:ingester"), m),
        inbound: (m) => inbound(ic(`service:${m.service}`), m),
      };
    });
    JOB_TABS.add("ingest");
    // Meetings to read (files in the drop folder, or stored but unread) and messages to triage: an `ingest` tab does it,
    // never the conductor's loop.
    CONDUCTOR_JOBS.add({
      name: "ingest",
      run: async (c) => {
        const now = nowMs();
        if (!(dropsReady(c.home, now).length || unread(c.db).length || readyToTriage(c).ids.length)) return;
        const last = jobRuns.find(c.db, { job: "ingest" }, { order: [["at", "desc"]] });
        if (last?.status === "started" && now - last.at < RUNNING_MS) return;
        jobRuns.insert(c.db, { job: "ingest", at: now, status: "started", note: "meetings or messages to read" });
        await c.launcher.start({
          label: "ingest",
          title: "Reading meetings",
          group: "workers",
          cwd: c.home.root,
          env: { ...c.baseEnv, RADAR_HOME: c.home.root },
          command: `${c.jobCommand?.("ingest") ?? "radar ingest"} && exit`,
          owner: { kind: "job", job: "ingest" },
        });
        c.log.info("conductor.job", "opened the ingest tab: meetings to read");
      },
    });
    BRIEFING.add(({ db, home }) => {
      const meetings = sources.count(db, { kind: "meeting" });
      if (!meetings) return [];
      const last = sources.find(db, { kind: "meeting" }, { order: [["created_at", "desc"]] });
      const unreadN = sources.count(db, { kind: "meeting", extracted_at: null });
      return [
        `- Meetings read: ${meetings}${last ? `, latest "${last.title}" ${ago(last.created_at)} ago` : ""}${unreadN ? `; ${unreadN} not read yet` : ""}. New ones come from \`radar ingest <file>\` or files saved to ${home.root}/drop.`,
      ];
    });
    MODULE_COMMANDS.add(...COMMANDS);
    GLANCE.add(
      '- *Meetings and messages in*: `radar ingest <file>…` or `radar ingest - --title "…"` (pasted text) reads one now for what it promises, decides and teaches; `radar ingest` alone reads the drop folder.',
    );
    HELP_SECTIONS.add(HELP);
    UI_ROUTES.add(...ROUTES);
  },
} satisfies Module;
