// A command run detached in a folder of its own, for a workflow's node: started without waiting, its output in
// `out.log` and its exit code in `exit.code` when it ends, so a later pass (or a restarted Radar) reads how it ended. The
// folder is the caller's, under Radar's logs.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const TAIL = 4000;

/** Starts `argv` in `dir`, its stdin from `stdin` (a file in `dir`) when given; returns its process id. */
export function startDetached(dir: string, argv: string[], env: NodeJS.ProcessEnv, stdin?: string): number {
  const input = stdin ? ' < "$RADAR_STDIN"' : "";
  const child = spawn("sh", ["-c", `"$@"${input} > out.log 2>&1; echo $? > exit.code`, "sh", ...argv], {
    cwd: dir,
    detached: true,
    stdio: "ignore",
    env: { ...env, ...(stdin ? { RADAR_STDIN: join(dir, stdin) } : {}) },
  });
  child.unref();
  return child.pid ?? 0;
}

/** Whether a process we started is still running. */
export const alive = (pid: number): boolean => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Its output's last part. */
export const tailOf = (dir: string): string => {
  const f = join(dir, "out.log");
  if (!existsSync(f)) return "";
  const t = readFileSync(f, "utf8");
  return t.length > TAIL ? `…${t.slice(-TAIL)}` : t;
};

/** How it ended: its exit code and output; `running` while it runs; `lost` when its process is gone with no exit code
 *  (Radar or the machine restarted). */
export function detachedResult(
  dir: string,
  pid: number,
): { state: "running" } | { state: "lost"; out: string } | { state: "ended"; code: number; out: string } {
  const codeFile = join(dir, "exit.code");
  if (!existsSync(codeFile)) return alive(pid) ? { state: "running" } : { state: "lost", out: tailOf(dir) };
  return { state: "ended", code: Number(readFileSync(codeFile, "utf8").trim()), out: tailOf(dir) };
}

/** Stops it and what it started. */
export function stopDetached(pid: number): void {
  if (!alive(pid)) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    /* it ended meanwhile */
  }
}

/** The outcome and outputs its last line of output names, when that line is `{"outcome": …, "outputs": {…}}`. */
export function printedOutcome(out: string): { outcome: string; outputs: Record<string, unknown> } | null {
  const last = out.trimEnd().split("\n").at(-1)?.trim() ?? "";
  if (!last.startsWith("{")) return null;
  try {
    const v = JSON.parse(last) as { outcome?: unknown; outputs?: unknown };
    if (typeof v.outcome !== "string") return null;
    return { outcome: v.outcome, outputs: v.outputs && typeof v.outputs === "object" ? (v.outputs as Record<string, unknown>) : {} };
  } catch {
    return null;
  }
}
