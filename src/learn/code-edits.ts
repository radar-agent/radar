// Learning from your changes to code. When a worker hands a ticket back for review, Radar notes the branch's head. When
// you close the ticket, anything you changed on the branch since then (your commits, or the worker's tip compared with
// what was merged) is recorded as an edit scoped to the repo: what the agent wrote, and what it became.
import { type Actor, type Db, event } from "../data/db.ts";
import * as events from "../data/tables/events.ts";
import { git } from "../pool/git.ts";
import { findRepo } from "../pool/repos.ts";
import type { Ticket } from "../tasks/tickets.ts";
import { type Edit, recordEdit } from "./edits.ts";

/** Remembers the branch head at hand-back. */
export function noteHandback(db: Db, actor: Actor, t: Ticket): string | null {
  if (!t.repo || !t.branch) return null;
  const repo = findRepo(db, t.repo);
  if (!repo) return null;
  const r = git(repo.path, ["rev-parse", "--verify", "--quiet", `refs/heads/${t.branch}`]);
  if (!r.ok) return null;
  const sha = r.stdout.trim();
  event(db, actor, "handback", t.id, { branch: t.branch, sha });
  return sha;
}

/** Records the edit between the hand-back and the branch now, if you changed it. Returns the edit, or null. */
export function captureCodeEdit(db: Db, actor: Actor, t: Ticket): Edit | null {
  if (!t.repo || !t.branch) return null;
  const repo = findRepo(db, t.repo);
  if (!repo) return null;
  const hb = events.find(db, { ticket: t.id, kind: "handback" }, { order: [["seq", "desc"]] });
  if (!hb) return null;
  const handback = (hb.payload as { sha: string }).sha;
  const head = git(repo.path, ["rev-parse", "--verify", "--quiet", `refs/heads/${t.branch}`]);
  if (!head.ok || head.stdout.trim() === handback) return null;
  const baseRef = git(repo.path, ["rev-parse", "--verify", "--quiet", `${repo.fetch_remote}/${t.base ?? repo.base}`]).ok
    ? `${repo.fetch_remote}/${t.base ?? repo.base}`
    : (t.base ?? repo.base);
  const mb = git(repo.path, ["merge-base", baseRef, handback]);
  if (!mb.ok) return null;
  const base = mb.stdout.trim();
  const diff = (to: string) => git(repo.path, ["diff", "--no-color", "--unified=2", base, to]).stdout.slice(0, 60_000);
  return recordEdit(db, actor, {
    domain: "code",
    scope: `repo:${t.repo}`,
    context: `ticket:${t.id}`,
    before: diff(handback),
    after: diff(head.stdout.trim()),
  });
}
