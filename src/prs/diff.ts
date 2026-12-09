// A PR's change, read from git in the repo's clone rather than asked of the forge: its head against where it branched
// from its base (`base...head`), as the files it touches or the whole diff. The head is fetched by its branch on the
// fetch remote when the clone doesn't have that commit yet; only the clone's remote-tracking refs change.
import { run } from "../lib/run.ts";
import type { Repo } from "../pool/repos.ts";
import type { PrRow } from "./prs.ts";
import { PrError, prStatus } from "./prs.ts";

const git = (cwd: string, ...a: string[]) => run("git", ["-C", cwd, ...a], { timeoutMs: 120_000 });

/** The PR's diff from its base, or the files it changes (`--name-status`) when `files`. */
export function prDiff(row: PrRow, repo: Pick<Repo, "path" | "fetch_remote">, o: { files?: boolean } = {}): string {
  const snap = prStatus(row)?.snap;
  if (!snap) throw new PrError(`Radar hasn't read ${row.key} yet (radar pr sync)`);
  const has = (ref: string) => git(repo.path, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).ok;
  const base = `refs/remotes/${repo.fetch_remote}/${snap.baseRef}`;
  if (!has(snap.headSha) || !has(base))
    git(
      repo.path,
      "fetch",
      "--quiet",
      repo.fetch_remote,
      `+refs/heads/${snap.baseRef}:${base}`,
      ...(snap.headOwner && snap.headOwner !== snap.owner
        ? []
        : [`+refs/heads/${snap.headRef}:refs/remotes/${repo.fetch_remote}/${snap.headRef}`]),
    );
  if (!has(snap.headSha))
    throw new PrError(`${row.key}'s head ${snap.headSha.slice(0, 10)} isn't in ${repo.path} (a fork's branch, or not pushed yet)`);
  if (!has(base)) throw new PrError(`${row.key}'s base ${snap.baseRef} isn't on ${repo.fetch_remote}`);
  const r = git(repo.path, "diff", ...(o.files ? ["--name-status"] : []), `${base}...${snap.headSha}`);
  if (!r.ok) throw new PrError(`git diff failed: ${r.stderr.trim().slice(0, 300)}`);
  return r.stdout;
}
