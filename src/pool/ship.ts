// Whether a ticket's work has left its branch: its own commits are on its base (landed, or merged as the same patch)
// or in a pull request, as the ticket lands (src/pool/repos.ts landing). A ticket goes done only once that's true,
// whatever path closes it (src/tasks/tickets.ts setStatus, src/tasks/finish.ts), so no path can close finished work
// that was never reviewed, pushed or landed. Reads the database and git only; imports nothing about tickets, so the
// ticket lifecycle can ask it.
import type { Db } from "../data/db.ts";
import * as events from "../data/tables/events.ts";
import * as prs from "../data/tables/prs.ts";
import { stageDef, stageOf } from "../tasks/stages.ts";
import { git, refExists } from "./git.ts";
import { findRepo, type Land, landing, type Repo } from "./repos.ts";

/** The remote branches whose commits are never a ticket's own: the repo's default branch, and `onto`'s remote copy.
 *  Cherry-picking commits already on the remote would rewrite them on the local trunk. */
export function remotesFor(repo: Pick<Repo, "fetch_remote" | "push_remote" | "base">, onto: string): string[] {
  return [
    ...new Set([`${repo.fetch_remote}/${repo.base}`, `${repo.fetch_remote}/${onto}`, `${repo.push_remote ?? repo.fetch_remote}/${onto}`]),
  ];
}

/** The ticket's own commits, oldest first: on its branch, on neither `onto` nor any of `remotes` (the remote default
 *  branch, `onto`'s remote copy), and not already on `onto` as the same patch. */
export function ticketCommits(path: string, t: { branch: string | null }, onto: string, remotes: string[]): string[] {
  const not = remotes.filter((r) => refExists(path, `refs/remotes/${r}`)).map((r) => `^refs/remotes/${r}`);
  const r = git(
    path,
    ["rev-list", "--reverse", "--no-merges", "--cherry-pick", "--right-only", `refs/heads/${onto}...refs/heads/${t.branch}`, ...not],
    60_000,
  );
  return r.ok ? r.stdout.trim().split("\n").filter(Boolean) : [];
}

/** The branch ticket `id` last landed on (`radar land --onto`, a trunk), or null if it never landed: where its commits
 *  are, whatever its recorded base. */
export function landedOn(db: Db, id: string): string | null {
  const e = events.find(db, { kind: "landed", ticket: id }, { order: [["seq", "desc"]] });
  const onto = (e?.payload as { onto?: unknown } | undefined)?.onto;
  return typeof onto === "string" ? onto : null;
}

/** The parts of a ticket `unshipped` reads. */
export type ShipTicket = Parameters<typeof landing>[2] & {
  repo: string | null;
  branch: string | null;
  base: string | null;
  stage?: string | null;
};

/** A ticket's work that hasn't shipped: its own commits, how it ships (`land`), and where (`onto`: the branch it lands
 *  on, or its PR's base). */
export type Unshipped = { commits: string[]; land: Land; onto: string; branch: string; repo: string };

/** The ticket's own commits that haven't shipped, or null when nothing of its own is left on its branch. Work that
 *  lands locally has shipped once it landed (`radar land`), or its commits are on its base. Work that goes out as a PR
 *  has shipped once a PR was opened on its branch (whatever became of it since); commits only here, or pushed with no
 *  PR to review them, haven't. A ticket with no repo or branch here has none, and nor does one whose stage doesn't
 *  write (a step-back reads another's branch). */
export function unshipped(db: Db, t: ShipTicket): Unshipped | null {
  const repo = t.repo ? findRepo(db, t.repo) : null;
  if (!repo || !t.branch || !refExists(repo.path, `refs/heads/${t.branch}`)) return null;
  const stage = stageDef(stageOf(t));
  if (stage && (stage.readOnly || stage.commits === false)) return null;
  // Landed is shipped: the trunk it landed on may since be rebuilt, so its commits are no longer read from there.
  if (landedOn(db, t.id)) return null;
  const land = landing(db, repo, t).land;
  const onto = t.base ?? repo.base;
  // A PR's own branch is its base (a round works on the PR's head): what isn't in the PR is checked against the PR.
  if (onto === t.branch && land === "pr") return null;
  // A PR on its branch, open or decided, holds its work: an open one's rounds and rebases are the PR's to follow.
  if (land === "pr" && (prs.exists(db, { repo: repo.name, head_ref: t.branch }) || prs.exists(db, { ticket: t.id }))) return null;
  const commits = ticketCommits(repo.path, t, onto, remotesFor(repo, onto));
  return commits.length ? { commits, land, onto, branch: t.branch, repo: repo.name } : null;
}

/** What to do with work that hasn't shipped, for whoever tried to close it. */
export function unshippedHelp(id: string, u: Unshipped): string {
  const how =
    u.land === "local"
      ? `they land locally on ${u.onto} once reviewed: \`radar status ${id} todo\` sends it back for one hand-back through the review gate, or \`radar land ${id}\` lands it now`
      : `they go out as a pull request: \`radar status ${id} todo\` sends it back for one hand-back through the review gate, which opens its PR, or \`radar pr create --ticket ${id} --from-draft\` opens it from its draft`;
  return `${id} has ${u.commits.length} commit(s) of its own on ${u.branch} that haven't shipped, and ${how}. Work that shouldn't ship is cancelled (\`radar status ${id} cancelled --why "…"\`); work that reached its base another way closes with \`radar status ${id} done --unshipped "where it went"\``;
}
