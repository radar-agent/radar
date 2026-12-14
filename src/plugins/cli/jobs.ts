// `radar plugin jobs`: every plugin's recurring jobs, when each next falls due, and the ticket it last filed.
import { bool } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { out } from "../../cli/output.ts";
import { local } from "../../lib/time.ts";
import { listJobs } from "../jobs.ts";
import { scheduleWords } from "../schedule.ts";
import { PLUGIN_CONTEXT } from "./check.ts";

export const jobsCommand = defineCommand({
  name: "plugin jobs",
  help: "radar plugin jobs [--json]   plugins' recurring jobs (metadata.radar.jobs): each one's skill, schedule, when it's next due and the ticket it last filed",
  flags: ["json"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const jobs = listJobs(c);
    if (bool(a, "json")) return out(JSON.stringify(jobs, null, 2));
    if (!jobs.length) return out("No plugin has recurring jobs.");
    return out(
      jobs
        .map((j) =>
          [
            `${j.problem ? "✗" : "✓"} ${j.plugin}/${j.job.name}: ${scheduleWords(j.job)}, skill ${j.skill ?? j.job.skill}${j.job.role ? `, role ${j.job.role}` : ""}`,
            j.problem
              ? `    ${j.problem}`
              : `    next: ${j.next ? local(j.next) : "—"}${j.row?.last_ticket ? ` · last: ${j.row.last_ticket}` : j.row ? "" : " (counts from when the conductor first reads it)"}`,
          ].join("\n"),
        )
        .join("\n"),
    );
  },
});
