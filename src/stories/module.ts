// Stories: the story writer (writer.ts). Agents set a ticket's story one section at a time; this module rewrites it as
// one current account when the picture changes (the `story` stage, storyteller by default), in a `stories` tab the
// conductor opens when one is ready. Without it, sections are still set, shown and synced to the tracker; they're just
// not rewritten as a whole.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MODULE_COMMANDS } from "../cli/command.ts";
import { CONDUCTOR_JOBS } from "../conductor/jobs.ts";
import { GLANCE } from "../context/briefing.ts";
import { MODULE_SCHEMA } from "../data/schema.ts";
import * as jobRuns from "../data/tables/job-runs.ts";
import { JOB_TABS } from "../herdr/session.ts";
import { DEFAULT_DIRS } from "../lib/layers.ts";
import type { Module } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { STAGES } from "../tasks/stages.ts";
import { STORY_COMMANDS } from "./cli.ts";
import { STORY_STAGES } from "./stages.ts";
import { markDue, ready } from "./writer.ts";

/** How long a `stories` tab is taken to be still writing before another may open. */
const RUNNING_MS = 30 * 60_000;

export default {
  id: "stories",
  doc: "the story writer: each ticket's story rewritten as one current account when the picture changes",
  register() {
    // The storyteller role (defaults/roles/), which goes when the module does.
    DEFAULT_DIRS.add(join(dirname(fileURLToPath(import.meta.url)), "defaults"));
    MODULE_SCHEMA.add(new URL("./data/migrations/", import.meta.url));
    STAGES.add(...STORY_STAGES);
    MODULE_COMMANDS.add(...STORY_COMMANDS);
    JOB_TABS.add("stories");
    GLANCE.add(
      "- *Stories*: Radar rewrites a ticket's story as one current account when the picture changes (`radar story <id>` shows it); `radar story rewrite <id>` does it now.",
    );
    CONDUCTOR_JOBS.add({
      name: "stories",
      run: async (c) => {
        markDue(c.db);
        const now = nowMs();
        if (!ready(c.db, now).length) return;
        const last = jobRuns.find(c.db, { job: "stories" }, { order: [["at", "desc"]] });
        if (last?.status === "started" && now - last.at < RUNNING_MS) return;
        jobRuns.insert(c.db, { job: "stories", at: now, status: "started", note: "stories to rewrite" });
        await c.launcher.start({
          label: "stories",
          title: "Writing stories",
          group: "workers",
          cwd: c.home.root,
          env: { ...c.baseEnv, RADAR_HOME: c.home.root },
          command: `${c.jobCommand?.("story rewrite --due") ?? "radar story rewrite --due"} && exit`,
          owner: { kind: "job", job: "stories" },
        });
        c.log.info("conductor.job", "opened the stories tab: stories to rewrite");
      },
    });
  },
} satisfies Module;
