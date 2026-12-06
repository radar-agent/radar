// Radar's ids (tickets `rd-…`, asks `ask-…`, review findings `f-…`) never go out to a forge. Everything Radar sends is
// checked here, at the two places it all passes: the forge router (PR titles and bodies, replies, comments, reviews)
// and the push (a new branch's name, the messages of the commits it adds). The check refuses rather than rewrites: a
// sentence with its id cut out stops making sense, so whoever wrote it says it again without one.

import { type Db, event } from "../data/db.ts";
import { outboundCheckStartedAt } from "../data/queries/forge.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";

/** When this check began here (recorded once as an event): commits authored before then go out as they are, so
 *  existing history is never blocked. */
export function checkedSince(db: Db): number {
  const recorded = () => outboundCheckStartedAt(db);
  const at = recorded();
  if (at !== null) return at;
  event(db, "radar", "outbound_check_started", null, {});
  // The time recorded, not a fresh clock reading: a later call must give the same answer.
  return recorded() ?? nowMs();
}

/** Radar's ids. A finding's id must have a digit, so an ordinary word (`f-string`) isn't one. */
const INTERNAL = /\b(?:rd|ask)-[a-z0-9]{6}\b|\bf-(?=[a-z]*\d)[a-z0-9]{6}\b/g;

export function internalIds(text: string | null | undefined): string[] {
  return [...new Set((text ?? "").match(INTERNAL) ?? [])];
}

export class OutboundError extends Error {}

const HOW =
  "Radar's ids stay inside Radar: refer to the issue the team tracks it under, or to another PR by its link, or just say what it is";

/** Throws when anything in `parts` (where it goes → its text) carries one of Radar's ids. */
export function outbound(parts: Record<string, string | null | undefined>): void {
  const found = Object.entries(parts).flatMap(([where, text]) => {
    const ids = internalIds(text);
    return ids.length ? [`${where} (${ids.join(", ")})`] : [];
  });
  if (found.length) throw new OutboundError(`not sent: Radar's internal ids in ${found.join("; ")}. ${HOW}.`);
}

const git = (cwd: string, ...args: string[]) => run("git", ["-C", cwd, ...args], { timeoutMs: 60_000 });

/** What a push of `refspecs` from `cwd` to `remote` would send that carries Radar's ids: a new branch with one in its
 *  name, and new commits with one in their message. A commit whose patch the remote already has isn't new (a rebase
 *  rewrites every commit). Commits authored before `since` (`checkedSince`) aren't judged. */
export function pushLeaks(cwd: string, remote: string, refspecs: { src: string; dst: string }[], since = 0): string[] {
  const out: string[] = [];
  for (const { src, dst } of refspecs) {
    const branch = dst.replace(/^refs\/heads\//, "");
    const there = git(cwd, "rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${branch}^{commit}`).stdout.trim();
    if (!there) {
      const ids = internalIds(branch);
      if (ids.length) out.push(`the new branch's name ${branch} (${ids.join(", ")})`);
    }
    // New: on no branch the remote has (so not the base's own commits a rebase brings in), and, when the branch is
    // there already, with no equivalent patch on it (so not the PR's old commits, rebased).
    const notThere = git(cwd, "rev-list", src, "--not", `--remotes=${remote}`).stdout.split("\n").filter(Boolean);
    const rewritten = there
      ? new Set(
          git(cwd, "cherry", there, src)
            .stdout.split("\n")
            .filter((l) => l.startsWith("- "))
            .map((l) => l.slice(2).trim()),
        )
      : new Set<string>();
    const fresh = notThere.filter((sha) => !rewritten.has(sha));
    for (const sha of fresh) {
      // The author date, which a rebase or an amend keeps.
      if (since && Number(git(cwd, "log", "-1", "--format=%at", sha).stdout.trim()) * 1000 < since) continue;
      const msg = git(cwd, "log", "-1", "--format=%B", sha).stdout;
      const ids = internalIds(msg);
      if (ids.length) out.push(`commit ${sha.slice(0, 10)} "${msg.split("\n")[0]?.slice(0, 80)}" (${ids.join(", ")})`);
    }
  }
  return out;
}
