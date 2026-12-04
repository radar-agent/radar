// Nothing internal goes out (docs/plans/trackers.md). Radar's ids (tickets `rd-…`, asks `ask-…`, review findings
// `f-…`) mean something only inside Radar: to a team reading a PR, a branch or a commit they're noise, and they leak
// how the work was run. So everything Radar sends to a forge is checked here, at the two places it all passes: the
// forge router (PR titles and bodies, replies, comments, reviews, on every forge) and the push (a new branch's name,
// and the messages of the commits it adds). The check refuses rather than rewrites: a sentence with its id cut out
// stops making sense, so whoever wrote it says it again without one.

import { type Db, event } from "../data/db.ts";
import { outboundCheckStartedAt } from "../data/queries/forge.ts";
import { run } from "../lib/run.ts";
import { nowMs } from "../lib/time.ts";

/** When this check began here (its first push, recorded once as an event): commits written before then go out as they
 *  are, so a trunk or a stack built up before it isn't stopped by history nobody can now cheaply rewrite. */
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

/** Radar's ids in `text`, each once. */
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

/** What a push of `refspecs` from `cwd` to `remote` would send that carries Radar's ids: a branch it creates on the
 *  remote with one in its name, and new commits with one in their message. A commit whose change the remote's branch
 *  (or, for a new branch, the base it starts from) already has, by patch, isn't new: a rebase rewrites every commit,
 *  and the old ones that went out before this check keep what they say. Commits authored before `since` (when the
 *  check began: `checkedSince`) aren't judged either. */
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
      // Written before the check existed (its author date, which a rebase or an amend keeps): goes out as it is.
      if (since && Number(git(cwd, "log", "-1", "--format=%at", sha).stdout.trim()) * 1000 < since) continue;
      const msg = git(cwd, "log", "-1", "--format=%B", sha).stdout;
      const ids = internalIds(msg);
      if (ids.length) out.push(`commit ${sha.slice(0, 10)} "${msg.split("\n")[0]?.slice(0, 80)}" (${ids.join(", ")})`);
    }
  }
  return out;
}
