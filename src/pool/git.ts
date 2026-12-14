// Git helpers for the pool. Every call is argv-only with a timeout, and `GIT_OPTIONAL_LOCKS=0` so read-only status
// calls never take the index lock out from under a worker.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { must, type RunResult, run } from "../lib/run.ts";

// Read at each call: later changes to process.env (an identity set for a run) must reach git.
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

/** A git operation a checkout can be left part way through. */
export type GitOp = "merge" | "rebase" | "am" | "cherry-pick" | "revert" | "bisect";

/** The operations left in progress in a checkout, read from its git dir. A cherry-pick or revert of several commits
 *  keeps `sequencer/` after a commit clears `CHERRY_PICK_HEAD`, and git refuses to switch branches until it's ended. */
export function opsInProgress(cwd: string): GitOp[] {
  const names = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer", "BISECT_LOG"];
  const paths = gitMust(cwd, ["rev-parse", ...names.flatMap((n) => ["--git-path", n])])
    .split("\n")
    .map((x) => (isAbsolute(x) ? x : join(cwd, x)));
  const path = (n: string) => paths[names.indexOf(n)] as string;
  const at = (n: string) => existsSync(path(n));
  const ops = new Set<GitOp>();
  if (at("MERGE_HEAD")) ops.add("merge");
  if (at("rebase-merge")) ops.add("rebase");
  if (at("rebase-apply")) ops.add(existsSync(join(path("rebase-apply"), "applying")) ? "am" : "rebase");
  if (at("CHERRY_PICK_HEAD")) ops.add("cherry-pick");
  if (at("REVERT_HEAD")) ops.add("revert");
  if (at("sequencer")) {
    const todo = join(path("sequencer"), "todo");
    ops.add(existsSync(todo) && /^\s*revert\b/.test(readFileSync(todo, "utf8")) ? "revert" : "cherry-pick");
  }
  if (at("BISECT_LOG")) ops.add("bisect");
  return [...ops];
}

// How each operation is ended. A cherry-pick or revert quits, keeping the commits it already made; a merge, rebase or
// am aborts, which puts the branch back as it was (a rebase's and an am's commits are still on the original).
const END: Record<GitOp, string[]> = {
  merge: ["merge", "--abort"],
  rebase: ["rebase", "--abort"],
  am: ["am", "--abort"],
  "cherry-pick": ["cherry-pick", "--quit"],
  revert: ["revert", "--quit"],
  bisect: ["bisect", "reset"],
};

/** Ends every operation left in progress, so the checkout can switch branches. A merge, rebase or am abort resets the
 *  files it touched: save what the checkout holds first. Returns what it ended; throws if one is still in progress. */
export function endOps(cwd: string): GitOp[] {
  const ops = opsInProgress(cwd);
  for (const op of ops) git(cwd, END[op]);
  const left = opsInProgress(cwd);
  if (left.length) throw new Error(`couldn't end the ${left.join(" and ")} in progress in ${cwd}`);
  return ops;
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
