// A PR with nothing left to do: its head has no changes beyond its base, or its change reached the base another way
// (another PR, a commit). Radar asks the person once per head whether to close it (`pr-close:<key>|<head>`), and runs
// no rounds on it while that ask is open; shepherding stays on. Code confirms "superseded" by test-merging the PR's head
// onto its base in a checkout a worker already holds (never one made for it): superseded when the merge changes nothing.

import { type Actor, type Db, event } from "../data/db.ts";
import { answeredWithRefPrefix, askWithRef, closeFailedAsks, openAskWithRefPrefix } from "../data/queries/asks.ts";
import type * as prs from "../data/tables/prs.ts";
import { createAsk } from "../inbox/asks.ts";
import { run } from "../lib/run.ts";

type PrRow = prs.PrRow;

const closeRef = (key: string, head: string | null) => `pr-close:${key}|${head ?? ""}`;

/** Asks the person once per head (`pr-close:<key>|<head>`) whether to close a PR with nothing left to do. Returns
 *  whether it asked (false: that head was asked about already). */
export function askToClose(db: Db, actor: Actor, row: PrRow, head: string | null, a: { question: string; why: string }): boolean {
  const ref = closeRef(row.key, head);
  if (askWithRef(db, ref)) return false;
  createAsk(db, actor, {
    question: a.question,
    why: a.why,
    options: [
      { choice: "Close it (Radar closes the PR and its ticket)", cost: "none" },
      { choice: "Keep it open: I'll look at it", cost: "none", risk: "it stays open, with no rounds until you answer" },
    ],
    recommend: 0,
    context: [row.url, ref],
    // One close ask per PR: the ask about a newer head replaces the older one's.
    supersedes: `pr-close:${row.key}`,
    ticket: row.ticket ?? undefined,
  });
  return true;
}

/** PRs still open whose close ask was answered "Close it": the PR, and the ask. The follower closes each
 *  (src/prs/prs.ts), so the answer acts whoever gave it and wherever. One whose close failed once isn't returned. */
export function closesAnswered(db: Db, open: (key: string) => PrRow | undefined): { row: PrRow; ask: string }[] {
  const failed = closeFailedAsks(db);
  return answeredWithRefPrefix(db, "pr-close:", 0).flatMap(({ id, ref }) => {
    if (failed.has(id)) return [];
    const row = open(ref.slice("pr-close:".length).split("|")[0] ?? "");
    return row && row.state === "OPEN" ? [{ row, ask: id }] : [];
  });
}

/** The open ask to close the PR (any head), if there is one: no round runs on the PR while it's open. */
export const openCloseAsk = (db: Db, key: string): string | null => openAskWithRefPrefix(db, `pr-close:${key}|`);

/** What a worker hands back to say its PR is superseded: `superseded by <PR or commit>` in an already-done handoff. */
export const SUPERSEDED_BY = /\bsuperseded by\s+([^\s,;:]+)/i;

/** Whether the PR's head adds nothing to its base: the head (HEAD of the checkout at `cwd`) test-merged onto the base
 *  (`<remote>/<base>`, fetched first) gives the base's own tree. Null when it can't tell (no such base, git too old
 *  for `merge-tree --write-tree`, a conflict). Reads and writes only objects in the checkout's repository. */
export function headAddsNothing(cwd: string, remote: string, base: string): boolean | null {
  const git = (...a: string[]) => run("git", ["-C", cwd, ...a], { timeoutMs: 120_000 });
  git("fetch", "--quiet", remote, `+refs/heads/${base}:refs/remotes/${remote}/${base}`);
  const baseRef = `refs/remotes/${remote}/${base}`;
  const baseTree = git("rev-parse", "--verify", "--quiet", `${baseRef}^{tree}`);
  if (!baseTree.ok) return null;
  const merged = git("merge-tree", "--write-tree", baseRef, "HEAD");
  if (!merged.ok) return null;
  const tree = merged.stdout.split("\n")[0]?.trim();
  return tree ? tree === baseTree.stdout.trim() : null;
}

/** A PR found superseded (by the worker's word, or the test-merge): the person is asked once per head whether to close
 *  it, and `pr_superseded` says so. Returns whether it asked. */
export function noteSuperseded(
  db: Db,
  actor: Actor,
  row: PrRow,
  o: { head: string | null; how: "worker" | "test-merge"; by?: string | null; ticket?: string | null },
): boolean {
  const base = row.base_ref ?? "its base";
  const said =
    o.how === "worker"
      ? `its round says it's superseded${o.by ? ` by ${o.by}` : ""}`
      : `its head merged onto ${base} changes nothing: its change is already there`;
  const asked = askToClose(db, actor, row, o.head, {
    question: `${row.key} looks superseded: ${said}. Close it?`,
    why: "Radar runs no rounds on a PR whose change is already on its base; shepherding stays on, and nothing runs until you decide",
  });
  if (asked) event(db, actor, "pr_superseded", o.ticket ?? row.ticket, { pr: row.key, head: o.head ?? "", how: o.how, by: o.by ?? null });
  return asked;
}
