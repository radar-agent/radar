// Plugins' recurring jobs (`metadata.radar.jobs`): a schedule, and either a skill with a brief or a command to run.
// When a skill's job falls due, the conductor's job files a ticket for it, labelled with the skill
// (`skill:<plugin>:<skill>`) so its run gets that skill and starts where it can run. A command's job runs in the
// background with no agent (src/plugins/runs.ts). One whose last ticket is still open or last run still going, or that
// can't run here, is skipped until its next time, and said (an event, and the lead's "Needs fixing").
import { listSkills } from "../context/skills.ts";
import { type Db, event } from "../data/db.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import { nextDue, scheduleProblem } from "../lib/schedule.ts";
import { nowMs } from "../lib/time.ts";
import { createTicket, getTicket } from "../tasks/tickets.ts";
import * as jobsTable from "./data/plugin-jobs.ts";
import { allChecks } from "./health.ts";
import type { Job } from "./manifest.ts";
import { listPlugins, type Plugin } from "./plugins.ts";
import { commandWords, startRun, stillRunning } from "./runs.ts";

/** The label on every ticket a job files: `job:<plugin>/<job>`. */
export const jobLabel = (plugin: string, job: string) => `job:${plugin}/${job}`;

/** The skill a job names: its plugin's (`weekly` is `<plugin>:weekly`), or any skill by its full name. */
export function jobSkill(home: Home, p: Plugin, j: Job): string | null {
  if (!j.skill) return null;
  const own = p.skills.find((s) => s.local === j.skill || s.name === j.skill);
  if (own) return own.name;
  return listSkills(home).some((s) => s.name === j.skill) ? j.skill : null;
}

export type JobView = {
  plugin: string;
  job: Job;
  skill: string | null;
  /** A command's job: the words after `radar plugin run <plugin>`; null for a skill's. */
  run: string[] | null;
  problem: string | null;
  next: number | null;
  row: jobsTable.JobRow | null;
};

/** Every plugin's jobs, with when each is next due. */
export function listJobs(c: { db: Db; home: Home }, now = nowMs()): JobView[] {
  return listPlugins(c.home).flatMap((p) =>
    (p.manifest.radar.jobs ?? []).map((j): JobView => {
      const row = jobsTable.get(c.db, p.name, j.name) ?? null;
      const skill = jobSkill(c.home, p, j);
      const run = j.run ? commandWords(j.run) : null;
      const problem =
        scheduleProblem(j) ??
        (j.skill && j.run
          ? "a skill to file a ticket for, or a command to run: not both"
          : !j.skill && !run?.length
            ? "say what it does: a skill (with a brief) or a command to run"
            : j.skill && !j.brief
              ? "a skill's job needs a brief: what to tell the agent"
              : j.skill && !skill
                ? `no skill ${j.skill} (its plugin has ${p.skills.map((s) => s.local).join(", ") || "none"})`
                : null);
      const anchor = row?.last_due ?? row?.first_seen ?? now;
      return { plugin: p.name, job: j, skill, run, problem, next: problem ? null : nextDue(j, anchor, anchor), row };
    }),
  );
}

const OPEN = new Set(["backlog", "todo", "in_progress", "review"]);

/** Files a ticket for each job that's due; returns their ids. The first time Radar reads a job, its schedule starts
 *  counting from then: adding a plugin never files a backlog of past runs. */
export function runDueJobs(c: { db: Db; home: Home; cfg: Config }, now = nowMs()): string[] {
  const filed: string[] = [];
  // A job waits on its own skill (with its plugin's own needs), not on the plugin's other skills.
  const checks = allChecks(c);
  const status = (plugin: string, skill: string) =>
    checks.find((x) => x.plugin === plugin)?.skills.find((s) => s.name === skill)?.status ?? "ready"; // a skill not the plugin's needs nothing of it
  for (const v of listJobs(c, now)) {
    if (!v.row) {
      jobsTable.insert(c.db, { plugin: v.plugin, job: v.job.name, first_seen: now });
      continue;
    }
    if (v.problem || v.next === null || v.next > now) continue;
    if (v.run) {
      runCommandJob(c, v, now);
      continue;
    }
    if (!v.skill) continue;
    const last = v.row.last_ticket ? getTicket(c.db, v.row.last_ticket) : null;
    const skip =
      last && OPEN.has(last.status)
        ? `its last ticket ${last.id} is still ${last.status}`
        : status(v.plugin, v.skill) !== "ready"
          ? `${v.skill} is ${status(v.plugin, v.skill)} here (radar plugin check ${v.plugin})`
          : null;
    if (skip) {
      jobsTable.patch(c.db, v.plugin, v.job.name, { last_due: now });
      event(c.db, "radar", "plugin_job_skipped", null, { plugin: v.plugin, job: v.job.name, why: skip });
      continue;
    }
    const t = createTicket(c.db, "radar", {
      title: v.job.title ?? `${v.plugin}: ${v.job.name}`,
      brief: `${v.job.brief ?? ""}\n\nUse the ${v.skill} skill. This ticket is the ${v.plugin} plugin's recurring job ${v.job.name}.`,
      labels: [`skill:${v.skill}`, jobLabel(v.plugin, v.job.name)],
      ...(v.job.role ? { role: v.job.role } : {}),
      ...(v.job.repo ? { repo: v.job.repo } : {}),
      ...(v.job.priority !== undefined ? { priority: v.job.priority } : {}),
    });
    jobsTable.patch(c.db, v.plugin, v.job.name, { last_due: now, last_ticket: t.id });
    event(c.db, "radar", "plugin_job_filed", t.id, { plugin: v.plugin, job: v.job.name });
    filed.push(t.id);
  }
  return filed;
}

/** A command's job that's due: started in the background, unless the last run is still going or the plugin can't run. */
function runCommandJob(c: { db: Db; home: Home; cfg: Config }, v: JobView, now: number): void {
  const p = listPlugins(c.home).find((x) => x.name === v.plugin);
  const words = v.run as string[];
  const busy = stillRunning(c.db, v.plugin, v.job.name, words);
  // A command needs what the plugin itself needs (its programs, packages, settings), not what its skills do.
  const findings = allChecks(c).find((x) => x.plugin === v.plugin)?.findings ?? [];
  const status = findings.find((f) => f.status === "unavailable")?.status ?? findings.find((f) => f.status !== "ready")?.status ?? "ready";
  const skip = !p
    ? "its plugin isn't there"
    : busy
      ? `its last run ${busy.id} is still going`
      : status !== "ready"
        ? `${v.plugin} is ${status} here (radar plugin check ${v.plugin})`
        : null;
  jobsTable.patch(c.db, v.plugin, v.job.name, { last_due: now });
  if (skip || !p) {
    event(c.db, "radar", "plugin_job_skipped", null, { plugin: v.plugin, job: v.job.name, why: skip });
    return;
  }
  startRun(c, "radar", p, words, { job: v.job.name, asLead: true });
}

let lastRun = 0;

/** The conductor's job: once a minute at most. */
export function conductorJob(c: { db: Db; home: Home; cfg: Config }): void {
  const now = nowMs();
  if (now - lastRun < 60_000) return;
  lastRun = now;
  runDueJobs(c, now);
}
