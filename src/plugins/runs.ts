// Plugins' commands Radar runs in the background, with no agent: a job's `run` when it's due, and a page's `refresh`
// when the person asks. Each run is a row (plugin_runs) and a log in the plugin's data folder. Radar starts
// `radar plugin run-job <id>` detached; that process runs the command with the plugin's environment, writes its output
// to the log and records how it ended, so a run outlives whatever started it. A run Radar starts on its own runs with
// the lead's permissions (RADAR_ROLE=lead): what it sends to people waits for the person as the lead's would.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type Db, event, tx } from "../data/db.ts";
import type { Home } from "../lib/home.ts";
import { BIN } from "../lib/self.ts";
import { nowMs } from "../lib/time.ts";
import * as runs from "./data/plugin-runs.ts";
import { dataDir, type Plugin } from "./plugins.ts";

export class RunError extends Error {
  override name = "RunError";
}

/** A job's `run`, or a page's `refresh`, as the words after `radar plugin run <plugin>`. */
export const commandWords = (run: string | string[]): string[] => (Array.isArray(run) ? run : run.trim().split(/\s+/).filter(Boolean));

const alive = (pid: number | null) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Closes runs whose process is gone without saying how it ended (the machine slept through it, it was killed). */
export function closeLost(db: Db): void {
  for (const r of runs.unfinished(db))
    if (!alive(r.pid) && nowMs() - r.started_at > 10_000) {
      tx(db, () => {
        runs.patch(db, r.id, { ended_at: nowMs(), pid: null });
        event(db, "radar", "plugin_run_lost", null, { plugin: r.plugin, run: r.id, job: r.job });
      });
    }
}

/** The run of the same job (or the same command, for one with no job) still going, if any. */
export function stillRunning(db: Db, plugin: string, job: string | null, words: string[]): runs.RunRow | null {
  closeLost(db);
  const cmd = JSON.stringify(words);
  return runs.unfinished(db).find((r) => r.plugin === plugin && (job ? r.job === job : r.command === cmd)) ?? null;
}

/** Starts `words` of plugin `p` in the background and returns its run. Refuses while the same run is still going. */
export function startRun(
  c: { db: Db; home: Home },
  actor: string,
  p: Plugin,
  words: string[],
  o: { job?: string | null; asLead?: boolean } = {},
): runs.RunRow {
  if (!p.enabled) throw new RunError(`${p.name} is switched off (radar plugin on ${p.name})`);
  if (!words.length) throw new RunError("no command to run");
  const job = o.job ?? null;
  const busy = stillRunning(c.db, p.name, job, words);
  if (busy)
    throw new RunError(
      `${p.name} ${job ? `job ${job}` : words.join(" ")} is still running (since ${Temporal.Instant.fromEpochMilliseconds(busy.started_at).toString().slice(0, 16).replace("T", " ")} UTC)`,
    );
  const id = `run-${randomBytes(4).toString("hex")}`;
  const dir = join(dataDir(c.home, p.name), ".runs");
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `${id}.log`);
  runs.insert(c.db, { id, plugin: p.name, job, command: JSON.stringify(words), started_by: actor, started_at: nowMs(), log });
  const fd = openSync(log, "a");
  try {
    const child = spawn(process.execPath, [BIN, "plugin", "run-job", id], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: { ...process.env, RADAR_HOME: c.home.root, ...(o.asLead ? { RADAR_ROLE: "lead" } : {}) },
    });
    child.unref();
    runs.patch(c.db, id, { pid: child.pid ?? null });
  } finally {
    closeSync(fd);
  }
  event(c.db, actor, "plugin_run_started", null, { plugin: p.name, run: id, job, command: words.join(" ") });
  return runs.get(c.db, id) as runs.RunRow;
}

/** Records how a run ended (by the process that ran it). The row and its event are one write: a reader that sees
 *  the run ended also sees why. */
export function finishRun(db: Db, id: string, exit: number): void {
  const r = runs.get(db, id);
  if (!r) return;
  tx(db, () => {
    runs.patch(db, id, { ended_at: nowMs(), exit_code: exit, pid: null });
    event(db, "radar", exit === 0 ? "plugin_run_ended" : "plugin_run_failed", null, {
      plugin: r.plugin,
      run: id,
      job: r.job,
      exit,
      ms: nowMs() - r.started_at,
    });
  });
}

export type RunView = runs.RunRow & { words: string[]; status: "running" | "ok" | "failed" | "lost"; tail: string };

/** A run as people read it: its state and the last lines of its log. */
export function runView(r: runs.RunRow, lines = 20): RunView {
  const tail = existsSync(r.log) && statSync(r.log).size ? readFileSync(r.log, "utf8").trimEnd().split("\n").slice(-lines).join("\n") : "";
  const status = r.ended_at === null ? "running" : r.exit_code === null ? "lost" : r.exit_code === 0 ? "ok" : "failed";
  return { ...r, words: JSON.parse(r.command) as string[], status, tail };
}

export const recentRuns = (db: Db, plugin: string | null, limit = 20): RunView[] => {
  closeLost(db);
  return runs.recent(db, plugin, limit).map((r) => runView(r));
};
