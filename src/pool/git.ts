// Git helpers for the pool. Every call is argv-only with a timeout, and `GIT_OPTIONAL_LOCKS=0` so read-only status
// calls never take the index lock out from under a worker.
import { realpathSync } from "node:fs";
import { must, type RunResult, run } from "../lib/run.ts";

// Read at each call, not once at load: a change to the environment after this module loaded (an identity set for a
// run, a test's) must reach git too.
const gitEnv = () => ({ ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" });
const T = 120_000;

export const git = (cwd: string, args: string[], timeoutMs = T): RunResult => run("git", args, { cwd, env: gitEnv(), timeoutMs });
export const gitMust = (cwd: string, args: string[], timeoutMs = T, env: Record<string, string> = {}): string =>
  must("git", args, { cwd, env: { ...gitEnv(), ...env }, timeoutMs });

/** The absolute, real path of the repo's shared git dir: the same for a clone and all its worktrees. */
export function commonDir(cwd: string): string | null {
  const r = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!r.ok) return null;
  try {
    return realpathSync(r.stdout.trim());
  } catch {
    return null;
  }
}

export function refExists(cwd: string, ref: string): boolean {
  return git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok;
}

/** Tracked changes and untracked files git doesn't ignore. Ignored files (deps, build caches) never count. */
export function dirtyPaths(cwd: string): string[] {
  return gitMust(cwd, ["status", "--porcelain", "--untracked-files=all"]).split("\n").filter(Boolean);
}

export function currentBranch(cwd: string): string | null {
  const r = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return r.ok ? r.stdout.trim() : null;
}

export type WorktreeEntry = { path: string; head: string | null; branch: string | null; prunable: boolean };

/** `git worktree list --porcelain`, parsed. The first entry is the main checkout. */
export function worktrees(repo: string): WorktreeEntry[] {
  const out = gitMust(repo, ["worktree", "list", "--porcelain"]);
  const list: WorktreeEntry[] = [];
  for (const block of out.split("\n\n")) {
    const lines = block.split("\n").filter(Boolean);
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!path) continue;
    list.push({
      path,
      head: lines.find((l) => l.startsWith("HEAD "))?.slice(5) ?? null,
      branch:
        lines
          .find((l) => l.startsWith("branch "))
          ?.slice(7)
          .replace(/^refs\/heads\//, "") ?? null,
      prunable: lines.some((l) => l.startsWith("prunable")),
    });
  }
  return list;
}
