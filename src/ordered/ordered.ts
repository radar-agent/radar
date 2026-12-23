// Folders whose entries must land in the order of their names (a repo's migrations): a PR that adds one which sorts
// before an entry its base already has conflicts with the base, though git merges the two cleanly. Read from the repo's
// clone: the base is fetched at most every BASE_EVERY_MS, a PR's head only when the clone lacks it, and each answer is
// kept for its head and base, so asking on every read of a PR costs a lookup.

import type { PrSnap } from "../forge/forge.ts";
import { nowMs } from "../lib/time.ts";
import { git } from "../pool/git.ts";
import type { Repo } from "../pool/repos.ts";
import type { Clash } from "../prs/findings.ts";

export const BASE_EVERY_MS = 5 * 60_000;

/** A folder as the setting keeps it: from the repo's root, no leading `./` or trailing `/`. */
export const folder = (p: string) =>
  p
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/\/+$/, "");

/** Why `p` can't be an ordered folder, or null. */
export function folderProblem(p: string): string | null {
  const f = folder(p);
  if (!f) return "an empty path";
  if (f.startsWith("/") || /^[A-Za-z]:/.test(f)) return `${p} is absolute: give it from the repo's root, such as db/migrations`;
  if (f.split("/").includes("..")) return `${p} leaves the repo`;
  return null;
}

/** How an entry takes part in the order: the text before its first digit (`V` in `V12__tags.sql`, empty for
 *  `20261221_notes.ts`). Null for one with no number, such as a helpers folder or a note, which has no place in it. */
const form = (name: string): string | null => /^(\D*)\d/.exec(name)?.[1] ?? null;

/** `a` before `b`, both of one form: by the number after the form, then as text (`V2` before `V12`, `0009` before `0010`). */
function before(a: string, b: string): number {
  const n = (x: string) => /^\D*(\d+)/.exec(x)?.[1]?.replace(/^0+(?=\d)/, "") ?? "";
  const [na, nb] = [n(a), n(b)];
  return na.length - nb.length || (na < nb ? -1 : na > nb ? 1 : a < b ? -1 : a > b ? 1 : 0);
}

/** The entries `added` (names directly in the folder) that sort before the newest entry of the same form the base has
 *  there, each with that entry. */
export function outOfOrder(added: string[], base: string[]): { entry: string; after: string }[] {
  const mine = new Set(added);
  const out: { entry: string; after: string }[] = [];
  for (const entry of [...mine].sort()) {
    const f = form(entry);
    if (f === null || base.includes(entry)) continue;
    const newest = base
      .filter((b) => !mine.has(b) && form(b) === f)
      .sort(before)
      .at(-1);
    if (newest !== undefined && before(entry, newest) < 0) out.push({ entry, after: newest });
  }
  return out;
}

const bases = new Map<string, { sha: string | null; at: number }>();
const answers = new Map<string, Clash[]>();

const has = (cwd: string, sha: string) => git(cwd, ["cat-file", "-e", `${sha}^{commit}`]).ok;
const tracking = (repo: Repo, branch: string) => `refs/remotes/${repo.fetch_remote}/${branch}`;
const fetch = (repo: Repo, branch: string) =>
  git(repo.path, ["fetch", "--quiet", "--end-of-options", repo.fetch_remote, `+refs/heads/${branch}:${tracking(repo, branch)}`], 300_000)
    .ok;

/** The base's commit as last fetched, fetched again once BASE_EVERY_MS has passed. */
function baseSha(repo: Repo, branch: string, now: number): string | null {
  const k = `${repo.path}\0${branch}`;
  const known = bases.get(k);
  if (known && now - known.at < BASE_EVERY_MS) return known.sha;
  fetch(repo, branch);
  const r = git(repo.path, ["rev-parse", "--verify", "--quiet", `${tracking(repo, branch)}^{commit}`]);
  const sha = r.ok ? r.stdout.trim() : null;
  bases.set(k, { sha, at: now });
  return sha;
}

/** Names directly in `dir`, from paths under it. */
const entries = (dir: string, paths: string[]) => [...new Set(paths.map((p) => p.slice(dir.length + 1).split("/")[0] as string))];
const lines = (s: string) => s.split("\0").filter(Boolean);

/** The PR's clashes with its base in `dirs`. Empty when it can't tell: a fork's head, a base or head the clone can't
 *  fetch. */
export function clashes(repo: Repo, dirs: string[], pr: PrSnap, now = nowMs()): Clash[] {
  if (!dirs.length || (pr.headOwner && pr.headOwner !== pr.owner)) return [];
  const base = baseSha(repo, pr.baseRef, now);
  if (!base) return [];
  const k = [repo.path, pr.number, pr.headSha, base, ...dirs].join("\0");
  const known = answers.get(k);
  if (known) return known;
  if (!has(repo.path, pr.headSha) && !(fetch(repo, pr.headRef) && has(repo.path, pr.headSha))) return [];
  const out: Clash[] = [];
  for (const dir of dirs.map(folder)) {
    const d = git(repo.path, ["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", `${base}...${pr.headSha}`, "--", `${dir}/`]);
    const t = git(repo.path, ["ls-tree", "--name-only", "-z", base, "--", `${dir}/`]);
    if (!d.ok || !t.ok) return [];
    const added = entries(dir, lines(d.stdout));
    if (!added.length) continue;
    for (const { entry, after } of outOfOrder(added, entries(dir, lines(t.stdout))))
      out.push({
        key: `ordered:${dir}/${entry}`,
        text: `${dir}/${entry} sorts before ${dir}/${after}, which ${pr.baseRef} has: give it a name that sorts after that one.`,
      });
  }
  if (answers.size > 2000) answers.clear();
  answers.set(k, out);
  return out;
}
