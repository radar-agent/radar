// Plugins where work runs (src/plugins/ready.ts, jobs.ts, schedule.ts): a ticket's skills join its run's prompt with
// notes on what isn't ready, its route prefers a harness with the abilities they need, work that uses an installed
// plugin stays on this machine, and plugins' recurring jobs file tickets on schedule.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { compile } from "../src/context/compile.ts";
import { eventsOfKinds } from "../src/data/queries/invariants.ts";
import { setClock } from "../src/lib/time.ts";
import type { Machine } from "../src/machines/machines.ts";
import { listJobs, runDueJobs } from "../src/plugins/jobs.ts";
import { pluginsDir } from "../src/plugins/plugins.ts";
import { adviseRoutes, placement, skillNotes } from "../src/plugins/ready.ts";
import { nextDue, scheduleProblem } from "../src/plugins/schedule.ts";
import { createTicket, getTicket, setStatus } from "../src/tasks/tickets.ts";
import { type World, world } from "./helpers.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "plugins", "demo-video");
let w: World;
beforeEach(() => (w = world()));
afterEach(() => {
  setClock(null);
  w.cleanup();
});

const at = (iso: string) => Temporal.Instant.from(iso).epochMilliseconds;
const utc = (ms: number | null) => (ms === null ? null : Temporal.Instant.fromEpochMilliseconds(ms).toString());

/** A plugin of reports: no programs or packages, so it's ready anywhere; a weekly job and an attended skill. */
function reports(
  jobs: unknown[] = [{ name: "dep-report", skill: "dep-report", every: "friday", at: "15:00", brief: "Report outdated dependencies." }],
) {
  const root = join(pluginsDir(w.home), "reports");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      name: "reports",
      description: "Team reports",
      metadata: { radar: { jobs, skills: { "kickoff": { attended: true }, chart: { harness: ["artifacts"] } } } },
    }),
  );
  for (const [s, d] of [
    ["dep-report", "Reporting outdated dependencies: when asked for the weekly dependency report."],
    ["kickoff", "Drafting a project kickoff note with the person."],
    ["chart", "Publishing a chart as an artifact."],
  ]) {
    mkdirSync(join(root, "skills", s as string), { recursive: true });
    writeFileSync(join(root, "skills", s as string, "SKILL.md"), `---\nname: ${s}\ndescription: ${d}\n---\nSteps.\n`);
  }
}

test("schedules: a day and a time, weekdays, cron and a plain duration, in the given zone", () => {
  const wed = at("2026-12-09T12:00:00Z");
  assert.equal(utc(nextDue({ every: "friday", at: "15:00" }, wed, wed, "UTC")), "2026-12-11T15:00:00Z");
  const friEvening = at("2026-12-11T18:00:00Z");
  assert.equal(utc(nextDue({ every: "weekday", at: "17:10" }, friEvening, friEvening, "UTC")), "2026-12-14T17:10:00Z");
  assert.equal(utc(nextDue({ cron: "10 17 * * 1-5" }, friEvening, friEvening, "UTC")), "2026-12-14T17:10:00Z");
  assert.equal(utc(nextDue({ every: "6h" }, wed, wed - 3_600_000, "UTC")), "2026-12-09T17:00:00Z", "from the anchor");
  assert.equal(
    utc(nextDue({ every: "day", at: "09:00" }, wed, wed, "America/Denver")),
    "2026-12-09T16:00:00Z",
    "05:00 there: 09:00 the same day",
  );
  assert.match(scheduleProblem({ every: "fortnight" }) ?? "", /isn't a duration/);
  assert.match(scheduleProblem({ at: "25:00" }) ?? "", /isn't HH:MM/);
  assert.match(scheduleProblem({ cron: "* * *" }) ?? "", /isn't five fields/);
  assert.match(scheduleProblem({ cron: "0 9 * * 1", at: "09:00" }) ?? "", /not both/);
  assert.equal(scheduleProblem({}), "say when: every, at or cron");
});

test("a job files a ticket when it's due, with its skill; never a backlog of past runs, never two open at once", () => {
  reports();
  const c = { db: w.db, home: w.home, cfg: w.cfg };
  setClock(at("2026-12-09T12:00:00Z"));
  assert.deepEqual(runDueJobs(c), [], "the first read starts its schedule");
  const next = listJobs(c)[0]?.next ?? 0;
  assert.ok(next > at("2026-12-09T12:00:00Z"));

  setClock(next + 60_000);
  const [id] = runDueJobs(c);
  assert.ok(id);
  const t = getTicket(w.db, id);
  assert.ok(t);
  assert.equal(t.title, "reports: dep-report");
  assert.deepEqual(t.labels, ["skill:reports:dep-report", "job:reports/dep-report"]);
  assert.match(t.brief, /^Report outdated dependencies\.\n\nUse the reports:dep-report skill\./);
  assert.equal(t.status, "todo");

  setClock(next + 7 * 86_400_000 + 60_000);
  assert.deepEqual(runDueJobs(c), [], "last week's is still open");
  assert.match(String(eventsOfKinds(w.db, ["plugin_job_skipped"]).at(-1)?.p.why), /^its last ticket .* is still todo$/);

  setStatus(w.db, "human:me", id, "done");
  setClock(next + 14 * 86_400_000 + 60_000);
  assert.equal(runDueJobs(c).length, 1);
});

test("a job whose schedule or skill doesn't read is listed with why, and files nothing", () => {
  reports([
    { name: "bad-time", skill: "dep-report", every: "fortnight", brief: "x" },
    { name: "no-skill", skill: "nowhere", every: "day", at: "09:00", brief: "x" },
  ]);
  const jobs = listJobs({ db: w.db, home: w.home });
  assert.match(jobs.find((j) => j.job.name === "bad-time")?.problem ?? "", /isn't a duration/);
  assert.match(jobs.find((j) => j.job.name === "no-skill")?.problem ?? "", /no skill nowhere \(its plugin has /);
});

test("a ticket's skills join its run's prompt; a skill that isn't ready says what to do, one that needs the person says so", () => {
  reports();
  cpSync(FIXTURE, join(pluginsDir(w.home), "demo-video"), { recursive: true });
  const t = createTicket(w.db, "human:me", { title: "Weekly dependency report", labels: ["skill:reports:dep-report"] });
  const cc = compile({ db: w.db, home: w.home, cfg: w.cfg }, { role: "coder", ticket: t, dryRun: true });
  assert.match(cc.system, /reports:dep-report/);
  assert.ok(cc.role.skills.includes("reports:dep-report"), "and ships with it to a worker machine");

  const c = { db: w.db, home: w.home, cfg: w.cfg };
  const notes = skillNotes(c, ["reports:kickoff", "reports:dep-report", "demo-video:demo-video"], { attended: false, lead: false });
  assert.equal(notes.length, 2);
  assert.match(notes[0] ?? "", /^reports:kickoff needs the person there, and this run is unattended/);
  assert.match(notes[1] ?? "", /^demo-video:demo-video needs the person there/, "demo-video is attended too");
  const lead = skillNotes(c, ["demo-video:demo-video"], { attended: true, lead: true });
  assert.match(lead[0] ?? "", /^demo-video:demo-video can't run here yet \(.*\)\. Fix it: /);
});

test("route choice: a ticket's skill that needs artifacts puts a harness that has them first, where it has them", () => {
  reports();
  const routes = [
    { harness: "pi", connection: null, model: null, effort: null },
    { harness: "claude", connection: null, model: null, effort: null },
  ] as never[];
  const ticket = { id: "rd-1", title: "Chart", labels: ["skill:reports:chart"], repo: null };
  const q = (workerMode: "headless" | "interactive") => ({
    db: w.db,
    cfg: { ...w.cfg, workerMode },
    home: w.home,
    role: "coder",
    ticket,
    routes,
  });
  const a = adviseRoutes(w.home, q("interactive"));
  assert.deepEqual(
    a?.routes.map((r) => r.harness),
    ["claude", "pi"],
  );
  assert.match(a?.note ?? "", /reports:chart needs artifacts/);
  assert.equal(adviseRoutes(w.home, q("headless")), null, "no harness has artifacts in a headless run, so nothing to prefer");
  assert.equal(adviseRoutes(w.home, { ...q("interactive"), ticket: { ...ticket, labels: [] } }), null);
});

test("placement: work that uses a plugin with things installed stays on this machine", () => {
  cpSync(FIXTURE, join(pluginsDir(w.home), "demo-video"), { recursive: true });
  reports();
  const m = (kind: "local" | "node") => ({ name: kind === "local" ? "local" : "box", kind }) as Machine;
  const t = { labels: ["skill:demo-video:demo-video"], role: "coder" };
  assert.equal(placement(w.home, t, m("local")), null);
  assert.match(placement(w.home, t, m("node")) ?? "", /^box doesn't have the demo-video plugin set up/);
  assert.equal(placement(w.home, { labels: ["skill:reports:dep-report"] }, m("node")), null, "a plugin of text only runs anywhere");
});

test("radar new --skills labels the ticket, and refuses a skill that doesn't exist", () => {
  reports();
  const radar = (...args: string[]) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "../src/cli/main.ts"), ...args], {
      env: { ...process.env, RADAR_HOME: w.home.root },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const id = radar("new", "Weekly dependency report", "--skills", "reports:dep-report,research");
  assert.deepEqual(getTicket(w.db, id)?.labels, ["skill:reports:dep-report", "skill:research"]);
  assert.throws(() => radar("new", "x", "--skills", "nowhere"), /no skill nowhere/);
});
