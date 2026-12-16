// Checking a usage limit instead of assuming it, since a limit can lift before its stated reset. While a connection
// is held for a usage limit, the conductor sends it its smallest request (the adapter's `limitCheck`: the cheapest
// model, one word, no tools) every LIMIT_CHECK_MS, in the background; while one model of it is held for its own limit,
// the request runs on that model, if the adapter can. When one goes through, the hold lifts (a `limit_lifted` event,
// naming the model for a model's hold, which agentsFailing reads like `radar resume`). A check that still meets the
// limit changes nothing.
import { spawn } from "node:child_process";
import type { Db } from "../data/db.ts";
import { liftHold, scopeText } from "../harness/holds.ts";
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

/** Starts a check of `account` (harness/connection), or of its `model` alone, when it's due and none is running;
 *  resolves when it's done (the conductor doesn't wait for it). Returns null when there's nothing to check: the harness
 *  has no check (for that model), or one ran in the last LIMIT_CHECK_MS. */
export function checkLimit(
  c: { db: Db; home: Home; log: Logger; connectionEnv?: Record<string, string> },
  account: string,
  now = nowMs(),
  model?: string | null,
): Promise<CheckResult> | null {
  const [harness = "", connection = ""] = account.split("/");
  const key = scopeText({ account, model });
  let spec: { argv: string[]; input?: string } | null | undefined;
  try {
    const a = adapter(harness);
    spec = model ? a.limitCheck?.(connection, model) : a.limitCheck?.(connection);
    if (!spec) return null;
    if (running.has(key) || now - (last.get(key) ?? 0) < LIMIT_CHECK_MS) return null;
    last.set(key, now);
    running.add(key);
    // The connection's own key, where it has one (claude/api: ANTHROPIC_API_KEY from the vault).
    const env = agentEnv(
      a.env,
      c.connectionEnv ?? a.connectionEnv({ db: c.db, home: c.home }, { harness, connection, model: null, effort: null } as Route),
    );
    return limitChecks.run(spec.argv, spec.input, env, c.home.root).then((r) => {
      running.delete(key);
      if (r.ok) {
        c.log.info("conductor.limit_lifted", `${key}: a check went through, so its usage limit is gone: workers start on it again`);
        liftHold(c.db, "conductor", account, "a check request went through", undefined, model);
      } else c.log.info("conductor.limit_checked", `${key}: still held (${r.why.slice(0, 160)})`);
      return r;
    });
  } catch (e) {
    running.delete(key);
    c.log.warn("conductor.limit_check_failed", `${key}: couldn't check its limit: ${(e as Error).message}`);
    return null;
  }
}

/** Forgets when each account was last checked (tests). */
export function resetLimitChecks(): void {
  last.clear();
  running.clear();
}
