// Landing locally: a ticket whose work lands locally (land: local, src/pool/repos.ts landing) is never pushed and
// opens no PR. Once its review passes it waits in review, and `radar land` puts its commits on its base: usually a
// local trunk that collects a stack of work, which the person pushes (and opens one PR for) when it's all in.
//
// What lands is the ticket's own commits: those on its branch that are on neither the target nor the remote's default
// branch, minus any already on the target as an equivalent patch. They're cherry-picked in order onto the target in a
// throwaway worktree, so a branch cut from master lands on a trunk without dragging master's commits along, and a
// conflict changes nothing: the target only moves when every commit applied. The target then moves by compare-and-swap
// (or a fast-forward, in the worktree that has it checked out, which must be clean). Nothing is ever pushed.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import * as events from "../data/tables/events.ts";
import { getTicket, setStatus, type Ticket } from "../tasks/tickets.ts";
import { git, refExists } from "./git.ts";
import { getRepo, landing, type Repo } from "./repos.ts";

export class LandError extends Error {
  override name = "LandError";
}

export type Landed = { onto: string; commits: string[]; from: string; to: string };

/** The remote branches whose commits are never a ticket's own: the repo's default branch, and `onto`'s remote copy.
 *  A branch cut from a trunk's remote copy holds what someone else pushed there; landing those by cherry-pick would
 *  copy them onto the local trunk, a rewrite of what the remote already has (test/trunk.test.ts, push-fast-forward:
 *  the copy matched the original only when git made it in the same second). */
export function remotesFor(repo: Pick<Repo, "fetch_remote" | "push_remote" | "base">, onto: string): string[] {
  return [
    ...new Set([`${repo.fetch_remote}/${repo.base}`, `${repo.fetch_remote}/${onto}`, `${repo.push_remote ?? repo.fetch_remote}/${onto}`]),
  ];
}

/** Lands ticket `id`'s commits on `onto` (default: its base, else the repo's). The ticket goes to done. */
export function landTicket(db: Db, actor: Actor, id: string, o: { onto?: string; force?: boolean } = {}): Landed {
  const t = getTicket(db, id);
  if (!t) throw new LandError(`no ticket ${id}`);
  if (!t.repo || !t.branch) throw new LandError(`${id} has no branch in a repo: nothing to land`);
  if (t.status === "in_progress") throw new LandError(`${id} is being worked on: land it once it's handed back`);
  if (t.status === "cancelled") throw new LandError(`${id} is cancelled`);
  // A done ticket can land too (finished, then closed before anyone landed it), but only once.
  if (t.status === "done" && events.exists(db, { kind: "landed", ticket: id }))
    throw new LandError(`${id} already landed (radar trunk status shows where)`);
  const repo = getRepo(db, t.repo);
  const l = landing(db, repo, t);
  if (l.land !== "local" && !o.force)
    throw new LandError(`${id} lands as a pull request (${l.from}), not locally: radar patch ticket ${id} --land local first, or --force`);
  const onto = o.onto ?? t.base ?? repo.base;
  const landed = landCommits(
    repo.path,
    remotesFor(repo, onto),
    t.branch,
    onto,
    `radar land ${id}`,
    `A round can rebase it: radar patch ticket ${id} --status todo --brief "rebase onto ${onto}…"`,
  );
  event(db, actor, "landed", id, { ...landed, branch: t.branch });
  if (t.status !== "done")
    setStatus(db, actor, id, "done", {
      reason: `landed on ${onto} (${landed.commits.length} commit${landed.commits.length === 1 ? "" : "s"}, ${landed.to.slice(0, 9)}); not pushed`,
    });
  return landed;
}

/** Puts `branch`'s own commits on `onto` (a local branch), by cherry-pick in a throwaway worktree; `onto` moves only
 *  when every commit applied. Nothing is pushed. `remotes` are the remote branches whose commits aren't the branch's
 *  own (`remotesFor`). */
export function landCommits(path: string, remotes: string[], branch: string, onto: string, why: string, onConflict = ""): Landed {
  const g = (args: string[], cwd = path) => git(cwd, args, 300_000);
  if (!refExists(path, `refs/heads/${onto}`)) throw new LandError(`there's no local branch ${onto} to land on`);
  if (!refExists(path, `refs/heads/${branch}`)) throw new LandError(`there's no local branch ${branch}`);
  const commits = ticketCommits(path, { branch }, onto, remotes);
  if (!commits.length) throw new LandError(`${branch} has no commits that ${onto} doesn't already have`);
  const wip = commits.filter((c) => g(["log", "-1", "--format=%B", c]).stdout.includes("Radar-WIP: true"));
  if (wip.length)
    throw new LandError(
      `${branch} has Radar's WIP commits (${wip.map((c) => c.slice(0, 9)).join(", ")}): fold them into real commits first`,
    );

  const from = g(["rev-parse", `refs/heads/${onto}`]).stdout.trim();
  const tmp = mkdtempSync(join(tmpdir(), "radar-land-"));
  const wt = join(tmp, "wt");
  try {
    if (!g(["worktree", "add", "--quiet", "--detach", wt, from]).ok) throw new LandError(`couldn't make a worktree of ${onto}`);
    // Cherry-picking writes commits, so git needs a committer: the person's, or Radar's on a machine with none set
    // (a fresh worker machine, a CI runner), where git would otherwise refuse with "empty ident name".
    const ident = g(["var", "GIT_COMMITTER_IDENT"], wt).ok ? [] : ["-c", "user.name=Radar", "-c", "user.email=radar@localhost"];
    const pick = g([...ident, "-c", "core.hooksPath=/dev/null", "cherry-pick", "--allow-empty", ...commits], wt);
    if (!pick.ok) {
      const conflicts = g(["diff", "--name-only", "--diff-filter=U"], wt).stdout.trim().split("\n").filter(Boolean);
      g(["cherry-pick", "--abort"], wt);
      // Only a conflict is the branch's to fix by rebasing; anything else (git itself failing) says what git said.
      if (!conflicts.length)
        throw new LandError(
          `couldn't put ${branch} on ${onto}: git said ${pick.stderr.trim().split("\n").slice(-2).join(" | ")}. Nothing changed.`,
        );
      throw new LandError(
        `${branch} doesn't apply cleanly on ${onto}: conflicts in ${conflicts.join(", ")}. Nothing changed.${onConflict ? ` ${onConflict}` : ""}`,
      );
    }
    const to = g(["rev-parse", "HEAD"], wt).stdout.trim();
    const holder = checkedOutAt(path, onto);
    if (holder) {
      if (g(["status", "--porcelain", "--untracked-files=no"], holder).stdout.trim())
        throw new LandError(`${onto} is checked out at ${holder} with uncommitted changes: commit or stash them, then land again`);
      const ff = g(["merge", "--quiet", "--ff-only", to], holder);
      if (!ff.ok) throw new LandError(`couldn't fast-forward ${onto} at ${holder}: ${ff.stderr.trim().split("\n").at(-1)}`);
    } else if (!g(["update-ref", "-m", why, `refs/heads/${onto}`, to, from]).ok) {
      throw new LandError(`${onto} moved while ${branch} was landing: land again`);
    }
    return { onto, commits, from, to };
  } finally {
    g(["worktree", "remove", "--force", wt]);
    rmSync(tmp, { recursive: true, force: true });
    g(["worktree", "prune"]);
  }
}

/** The ticket's own commits, oldest first: on its branch, on neither `onto` nor any of `remotes` (the remote default
 *  branch, `onto`'s remote copy), and not already on `onto` as the same patch. */
export function ticketCommits(path: string, t: Pick<Ticket, "branch">, onto: string, remotes: string[]): string[] {
  const not = remotes.filter((r) => refExists(path, `refs/remotes/${r}`)).map((r) => `^refs/remotes/${r}`);
  const r = git(
    path,
    ["rev-list", "--reverse", "--no-merges", "--cherry-pick", "--right-only", `refs/heads/${onto}...refs/heads/${t.branch}`, ...not],
    60_000,
  );
  return r.ok ? r.stdout.trim().split("\n").filter(Boolean) : [];
}

export function checkedOutAt(path: string, branch: string): string | null {
  const lines = git(path, ["worktree", "list", "--porcelain"]).stdout.split("\n");
  let wt: string | null = null;
  for (const line of lines) {
    if (line.startsWith("worktree ")) wt = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return wt;
  }
  return null;
}
