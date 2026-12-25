// A command run detached in a folder of its own, for a workflow's node: started without waiting, its output in
// `out.log` and its exit code in `exit.code` when it ends, so a later pass (or a restarted Radar) reads how it ended. The
// folder is the caller's, under Radar's logs.

import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

/** How much of the output's end a handoff keeps. */
const TAIL = 4000;
/** The most output a step's result is read from, in bytes: past it the step fails, never passing part of it on. */
export const MAX_OUTPUT = 2_000_000;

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

/** The output's last part, for a handoff: words to read, never data to parse. */
const tailOf = (out: string): string => (out.length > TAIL ? `…${out.slice(-TAIL)}` : out);

/** How it ended: its exit code, all it printed (`out`) and the last part of that (`tail`); `running` while it runs;
 *  `lost` when its process is gone with no exit code (Radar or the machine restarted). `tooLong`: it printed more than
 *  MAX_OUTPUT, so `out` is empty and only the tail is read. */
export function detachedResult(
  dir: string,
  pid: number,
): { state: "running" } | { state: "lost"; tail: string } | { state: "ended"; code: number; out: string; tail: string; tooLong?: string } {
  const codeFile = join(dir, "exit.code");
  const ended = existsSync(codeFile);
  if (!ended && alive(pid)) return { state: "running" };
  const { out, tail, tooLong } = outputOf(join(dir, "out.log"));
  if (!ended) return { state: "lost", tail };
  return { state: "ended", code: Number(readFileSync(codeFile, "utf8").trim()), out, tail, ...(tooLong ? { tooLong } : {}) };
}

function outputOf(file: string): { out: string; tail: string; tooLong?: string } {
  if (!existsSync(file)) return { out: "", tail: "" };
  const size = statSync(file).size;
  if (size <= MAX_OUTPUT) {
    const out = readFileSync(file, "utf8");
    return { out, tail: tailOf(out) };
  }
  const end = Buffer.alloc(TAIL);
  const fd = openSync(file, "r");
  try {
    readSync(fd, end, 0, TAIL, size - TAIL);
  } finally {
    closeSync(fd);
  }
  const tooLong = `it printed ${Math.ceil(size / 1_000_000)} MB, more than the ${MAX_OUTPUT / 1_000_000} MB a step may hand on: write what's large to a file and print its path (all of it is in ${file})`;
  return { out: "", tail: `…${end.toString("utf8")}`, tooLong };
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
