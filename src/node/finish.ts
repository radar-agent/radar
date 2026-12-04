// The end of a worker's run on another machine, on the hub (`radar node finish-run`, started by the hub when the node
// reports its run ended). The node has pushed the branch here; the review gate and the PR need a checkout of it, so
// this makes a temporary one, runs the same hand-back a worker on the hub runs (finishRun), and removes it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finishRun, type WorkerCtx } from "../conductor/worker.ts";
import type { RunEnd } from "../conductor/worker-api.ts";
import { git, refExists } from "../pool/git.ts";
import { findRepo } from "../pool/repos.ts";
import { getTicket, heartbeat } from "../tasks/tickets.ts";
import { forgetRun } from "./assign.ts";

export function finishRemote(c: WorkerCtx, id: string, epoch: number, end: RunEnd & { quick: boolean }): void {
  const log = c.log.with({ task: id });
  const t = getTicket(c.db, id);
  const repo = t?.repo ? findRepo(c.db, t.repo) : null;
  let dir: string | null = null;
  if (repo && t?.branch && refExists(repo.path, `refs/heads/${t.branch}`)) {
    dir = join(mkdtempSync(join(tmpdir(), "radar-review-")), id);
    const r = git(repo.path, ["worktree", "add", "--quiet", "--detach", dir, `refs/heads/${t.branch}`], 300_000);
    if (!r.ok) {
      log.error("hub.review_checkout", `couldn't check out ${t.branch} to review it: ${r.stderr.trim()}`);
      dir = null;
    }
  }
  const beat = (ms = c.cfg.leaseMs) => {
    try {
      heartbeat(c.db, id, epoch, ms);
    } catch {}
  };
  try {
    finishRun(c, id, epoch, { ...end, cwd: dir }, beat);
  } finally {
    if (dir && repo) {
      git(repo.path, ["worktree", "remove", "--force", dir]);
      rmSync(join(dir, ".."), { recursive: true, force: true });
    }
    forgetRun(c.db, id, epoch);
  }
}
