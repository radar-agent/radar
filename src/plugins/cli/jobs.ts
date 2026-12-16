// `radar plugin jobs`: every plugin's recurring jobs, when each next falls due, and the ticket it last filed or the run
// it last started.
import { bool } from "../../cli/args.ts";
import { defineCommand } from "../../cli/command.ts";
import { out } from "../../cli/output.ts";
import { scheduleWords } from "../../lib/schedule.ts";
import { local } from "../../lib/time.ts";
import { listJobs } from "../jobs.ts";
import { recentRuns } from "../runs.ts";
import { PLUGIN_CONTEXT } from "./check.ts";

export const jobsCommand = defineCommand({
  name: "plugin jobs",
  help: "radar plugin jobs [--json]   plugins' recurring jobs (metadata.radar.jobs): each one's skill or command, schedule, when it's next due, and its last ticket or run",
  flags: ["json"],
  context: PLUGIN_CONTEXT,
  run: (c, a) => {
    const jobs = listJobs(c);
    if (bool(a, "json")) return out(JSON.stringify(jobs, null, 2));
    if (!jobs.length) return out("No plugin has recurring jobs.");
    const runs = recentRuns(c.db, null, 200);
    const lastRun = (plugin: string, job: string) => runs.find((r) => r.plugin === plugin && r.job === job);
    const last = (j: (typeof jobs)[number]) => {
      const r = j.run ? lastRun(j.plugin, j.job.name) : null;
      if (r)
        return ` · last: ${r.id} ${r.status}${r.exit_code ? ` (exit ${r.exit_code})` : ""}, ${local(r.started_at)} (radar plugin runs ${j.plugin})`;
      if (j.row?.last_ticket) return ` · last: ${j.row.last_ticket}`;
      return j.row ? "" : " (counts from when the conductor first reads it)";
    };
    return out(
      jobs
        .map((j) =>
          [
            `${j.problem ? "✗" : "✓"} ${j.plugin}/${j.job.name}: ${scheduleWords(j.job)}, ${j.run ? `runs ${j.run.join(" ")}` : `skill ${j.skill ?? j.job.skill}`}${j.job.role ? `, role ${j.job.role}` : ""}`,
            j.problem ? `    ${j.problem}` : `    next: ${j.next ? local(j.next) : "—"}${last(j)}`,
          ].join("\n"),
        )
        .join("\n"),
    );
  },
});
