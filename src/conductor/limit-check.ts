// Checking a usage limit instead of assuming it. A limit hold used to last until the reset the message gave, tested
// only by one ticket's run an hour; a limit lifted early (more usage bought, a plan changed, a reset by hand) still held
// every worker (2026-11-30, a weekly limit for days; 2026-12-01, a 5-hour limit reset by hand). Now, while a connection
// is held for a usage limit, the conductor sends it its smallest request (the adapter's `limitCheck`: the cheapest
// model, one word, no tools) every LIMIT_CHECK_MS, in the background. When one goes through, the hold on that
// connection lifts (a `limit_lifted` event, which agentsFailing reads like `radar resume` for that connection). A check
// that still meets the limit changes nothing.
import { spawn } from "node:child_process";
import { type Db, event } from "../data/db.ts";
import { adapter } from "../harness/registry.ts";
import type { Route } from "../harness/routes.ts";
import { agentEnv } from "../lib/agent-env.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { isAgentDown } from "./conductor.ts";

export const LIMIT_CHECK_MS = 5 * 60_000;
const CHECK_TIMEOUT_MS = 90_000;

const last = new Map<string, number>();
const running = new Set<string>();

export type CheckResult = { ok: boolean; why: string };

/** How a check runs: tests replace `run`. */
export const limitChecks = {
  run(argv: string[], input: string | undefined, env: Record<string, string>, cwd: string): Promise<CheckResult> {
    return new Promise((resolve) => {
      const [cmd, ...args] = argv;
      let out = "";
      const child = spawn(cmd as string, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      const timer = setTimeout(() => child.kill("SIGTERM"), CHECK_TIMEOUT_MS);
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ ok: false, why: e.message });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        const text = out.trim().split("\n").slice(-3).join(" ").slice(0, 300);
        resolve({ ok: code === 0 && !isAgentDown(text), why: text || `exit ${code}` });
      });
      child.stdin.end(input ?? "");
    });
  },
};

/** Starts a check of `account` (harness/connection) when it's due and none is running; resolves when it's done (the
 *  conductor doesn't wait for it). Returns null when there's nothing to check: the harness has no check, or one ran in
 *  the last LIMIT_CHECK_MS. */
export function checkLimit(
  c: { db: Db; home: Home; log: Logger; connectionEnv?: Record<string, string> },
  account: string,
  now = nowMs(),
): Promise<CheckResult> | null {
  const [harness = "", connection = ""] = account.split("/");
  let spec: { argv: string[]; input?: string } | null | undefined;
  try {
    const a = adapter(harness);
    spec = a.limitCheck?.(connection);
    if (!spec) return null;
    if (running.has(account) || now - (last.get(account) ?? 0) < LIMIT_CHECK_MS) return null;
    last.set(account, now);
    running.add(account);
    // The connection's own key, where it has one (claude/api: ANTHROPIC_API_KEY from the vault).
    const env = agentEnv(
      a.env,
      c.connectionEnv ?? a.connectionEnv({ db: c.db, home: c.home }, { harness, connection, model: null, effort: null } as Route),
    );
    return limitChecks.run(spec.argv, spec.input, env, c.home.root).then((r) => {
      running.delete(account);
      if (r.ok) {
        c.log.info("conductor.limit_lifted", `${account}: a check went through, so its usage limit is gone: workers start on it again`);
        event(c.db, "conductor", "limit_lifted", null, { account, why: "a check request went through" });
      } else c.log.info("conductor.limit_checked", `${account}: still held (${r.why.slice(0, 160)})`);
      return r;
    });
  } catch (e) {
    running.delete(account);
    c.log.warn("conductor.limit_check_failed", `${account}: couldn't check its limit: ${(e as Error).message}`);
    return null;
  }
}

/** Forgets when each account was last checked (tests). */
export function resetLimitChecks(): void {
  last.clear();
  running.clear();
}
