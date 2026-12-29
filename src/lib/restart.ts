// Radar's long-running processes (the conductor, the hub, the web UI's server) follow the code on disk. Each loads its
// code once, while workers, hooks and commands start fresh on whatever is there, so after an upgrade (a new package, a
// pull in a checkout) a process left running would apply the old rules beside the new. Once the code has changed, has
// stayed the same for STABLE_MS (an update or an edit in progress is never half-loaded) and loads (`radar help` runs
// on it), the process exits with RESTART_EXIT, and the tab that runs it starts it again (SESSION_TABS,
// src/herdr/session.ts), as it does when the process crashed or was killed. Started any other way, it says once that it runs old code, and keeps running.
import { spawnSync } from "node:child_process";
import type { Logger } from "./log.ts";
import { BIN } from "./self.ts";
import { nowMs } from "./time.ts";
import { codeStamp } from "./version.ts";

/** The exit code that asks the tab running a process to start it again (EX_TEMPFAIL). */
export const RESTART_EXIT = 75;
/** Set by the tab that starts a process again when it exits with RESTART_EXIT. */
export const RESTARTS_ENV = "RADAR_RESTARTS";
/** How long new code must stay unchanged before a process moves to it. */
export const STABLE_MS = 60_000;
const EVERY_MS = 30_000;

/** The exit code of a process that SIGTERM stopped, as a shell gives it. Closing a tab or Ctrl-C never sends one, so
 *  something outside Radar did. */
export const TERMINATED_EXIT = 143;

/** The shell command a tab runs to keep `command` going: started again at once for new code, and after 5 seconds when it
 *  crashed or something killed it. It stays stopped when it ended well, or by Ctrl-C (130) or its tab closing (129). */
export const restartLoop = (command: string, again = command): string =>
  `${RESTARTS_ENV}=1 ${command}; while r=$?; [ $r -ne 0 ] && [ $r -ne 129 ] && [ $r -ne 130 ]; do [ $r -eq ${RESTART_EXIT} ] || sleep 5; ${RESTARTS_ENV}=1 ${again}; done`;

export type CodeWatch = {
  /** Looks at the code on disk now; true when the process should restart on it. */
  look(now?: number): boolean;
  stop(): void;
};

/** Watches the code on disk for `what` (the conductor, the hub…). `onNew` is called once, when the process should
 *  restart on new code; only where a tab starts it again (RESTARTS_ENV). `stamp` and `loads` are for tests. */
export function watchCode(o: {
  what: string;
  log: Logger;
  onNew: () => void;
  stamp?: () => string;
  loads?: () => string | null;
  restarts?: boolean;
  every?: number | null;
}): CodeWatch {
  const stamp = o.stamp ?? codeStamp;
  const loads = o.loads ?? newCodeProblem;
  const restarts = o.restarts ?? process.env[RESTARTS_ENV] === "1";
  const started = stamp();
  let seen: { stamp: string; since: number } | null = null;
  let said = "";
  let done = false;
  const look = (now = nowMs()): boolean => {
    if (done) return false;
    const s = stamp();
    if (s === started) {
      seen = null;
      return false;
    }
    if (seen?.stamp !== s) {
      seen = { stamp: s, since: now };
      return false;
    }
    if (now - seen.since < STABLE_MS || said === s) return false;
    said = s;
    if (!restarts) {
      o.log.warn(
        "code.changed",
        `Radar's code changed on disk; ${o.what} still runs the code it started with: restart radar to run the new`,
      );
      return false;
    }
    const problem = loads();
    if (problem) {
      o.log.error("code.broken", `Radar's new code doesn't load (${problem}): ${o.what} stays on the code it runs until it does`);
      return false;
    }
    o.log.info("code.restart", `Radar's code changed on disk: restarting ${o.what} on it`);
    done = true;
    o.onNew();
    return true;
  };
  const timer = o.every === null ? null : setInterval(() => look(), o.every ?? EVERY_MS);
  timer?.unref();
  return { look, stop: () => timer && clearInterval(timer) };
}

/** Why the code on disk doesn't run (`radar help` fails on it), or null when it does. */
function newCodeProblem(): string | null {
  const r = spawnSync(process.execPath, [BIN, "help"], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "ignore", "pipe"] });
  if (r.status === 0) return null;
  return (r.stderr ?? "").trim().split("\n").at(-1)?.slice(0, 200) || `radar help exited ${r.status ?? "on a signal"}`;
}
