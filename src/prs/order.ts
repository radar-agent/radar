// The order to merge a repo's open PRs in (`radar pr order`): from Radar's last read (no request to the forge) and real
// test merges in the clone's object store. The ready PRs are added to the base one at a time with
// `git merge-tree --write-tree`, each on the result of the ones before, so two PRs that share a file but merge cleanly
// aren't called a conflict. No checkout is touched: a run fetches remote-tracking refs and writes loose objects only.
// A clean merge says nothing about whether two changes work together.

import { fails, type PrSnap } from "../forge/forge.ts";
import { git } from "../pool/git.ts";
import type { Repo } from "../pool/repos.ts";
import { canMerge, type PrRow, prStage, prStates, prStatus } from "./prs.ts";
import { PrError } from "./review-draft.ts";

export type OrderedPr = {
  pr: string;
  number: number;
  title: string;
  url: string;
  author: string;
  /** Files changed and lines added or removed against what it's based on; null when its head isn't in the clone. */
  files: string[] | null;
  lines: number;
  stackedOn: number | null;
  notes: string[];
};
export type MergeOrder = {
  base: string;
  /** The oldest of the reads this is from (epoch ms); null with no PRs. */
  readAt: number | null;
  /** In the base's merge queue: they land first, so the rest is tested on top of them. */
  queued: OrderedPr[];
  /** Ready, and each merges cleanly after the ones before it. */
  order: OrderedPr[];
  /** Ready now, and in conflict once `after` is merged. */
  rebase: (OrderedPr & { after: number[] })[];
  needsApproval: OrderedPr[];
  blocked: (OrderedPr & { why: string })[];
  warnings: string[];
};

/** commit-tree needs an identity; these commits are never referenced or pushed. */
const AS = ["-c", "user.name=radar", "-c", "user.email=radar@localhost"];

/** `head` merged onto `onto`: the result as a commit no ref points at, or null when they conflict. */
function testMerge(cwd: string, onto: string, head: string): string | null {
  const m = git(cwd, ["merge-tree", "--write-tree", onto, head]);
  if (m.status === 1) return null;
  if (!m.ok) throw new PrError(`git merge-tree failed (it needs git 2.38 or newer): ${m.stderr.trim().slice(0, 300)}`);
  const tree = m.stdout.split("\n")[0]?.trim() ?? "";
  const c = git(cwd, [...AS, "commit-tree", tree, "-p", onto, "-p", head, "-m", "test merge"]);
  if (!c.ok) throw new PrError(`git commit-tree failed: ${c.stderr.trim().slice(0, 300)}`);
  return c.stdout.trim();
}

/** The files a head changes from where it branched off `from`, and how many lines. */
function changes(cwd: string, from: string, head: string): { files: string[]; lines: number } {
  const r = git(cwd, ["diff", "--numstat", "--no-renames", "-z", `${from}...${head}`]);
  if (!r.ok) throw new PrError(`git diff failed: ${r.stderr.trim().slice(0, 300)}`);
  const rows = r.stdout
    .split("\0")
    .filter(Boolean)
    .map((l) => l.split("\t"));
  return {
    files: rows.map((x) => x.slice(2).join("\t")),
    lines: rows.reduce((n, [add, del]) => n + (Number(add) || 0) + (Number(del) || 0), 0),
  };
}

/** Why a PR that isn't ready can't merge, from its last read. */
function whyBlocked(row: PrRow, p: PrSnap): string {
  const s = new Set(prStates(row));
  const failing = p.checks.filter(fails).map((c) => c.name);
  const why = [
    s.has("draft") && "a draft",
    s.has("conflict") && `conflicts with ${p.baseRef}`,
    s.has("behind") && `behind ${p.baseRef}`,
    s.has("dequeued") && "the merge queue took it out",
    s.has("failing") &&
      `failing ${failing.slice(0, 3).join(", ") || "a check"}${failing.length > 3 ? ` and ${failing.length - 3} more` : ""}`,
    (p.reviewDecision === "CHANGES_REQUESTED" || s.has("changes-requested")) && "changes requested",
    s.has("checks-running") && "checks still running",
    s.has("blocked") && "a branch rule isn't met",
    (!p.mergeable || p.mergeable === "UNKNOWN") && "the git host hasn't worked out whether it merges",
  ].filter(Boolean);
  return why.join("; ") || (p.reviewDecision === "APPROVED" ? "the git host won't merge it yet" : "open review threads, and no approval");
}

const DOCS = /(^|\/)docs?\/|\.(md|mdx|txt|rst)$/i;
const list = (ns: number[]) => ns.map((n) => `#${n}`).join(", ");

/** The merge order for `rows` (open PRs of one repo): those into `base`, and those stacked on one of them. Stacks go
 *  first, from the bottom up; then PRs that share no file with another ready one, smallest first; then the rest,
 *  smallest first, so when two conflict the biggest is the one left to rebase. */
export function mergeOrder(all: PrRow[], repo: Pick<Repo, "path" | "fetch_remote">, base: string): MergeOrder {
  const cwd = repo.path;
  const warnings: string[] = [];
  const open = all.flatMap((row) => {
    const s = row.state === "OPEN" ? prStatus(row) : null;
    return s ? [{ row, snap: s.snap, readAt: s.readAt }] : [];
  });
  type Pr = (typeof open)[number];
  const byHead = new Map(open.filter((x) => !x.snap.headOwner || x.snap.headOwner === x.snap.owner).map((x) => [x.snap.headRef, x]));
  /** The PRs under one in its stack, nearest first; null when the stack doesn't end at `base`. */
  const below = (x: Pr): Pr[] | null => {
    const out: Pr[] = [];
    for (let at = x; at.snap.baseRef !== base; ) {
      const p = byHead.get(at.snap.baseRef);
      if (!p || p === x || out.includes(p)) return null;
      out.push(p);
      at = p;
    }
    return out;
  };
  const prs = open.flatMap((x) => {
    const under = below(x);
    return under ? [{ ...x, under: under.map((u) => u.snap.number) }] : [];
  });

  const remote = (ref: string) => `refs/remotes/${repo.fetch_remote}/${ref}`;
  const has = (ref: string) => git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok;
  const fetch = (refs: string[]) =>
    git(cwd, ["fetch", "--quiet", repo.fetch_remote, ...refs.map((r) => `+refs/heads/${r}:${remote(r)}`)]).ok;
  if (!fetch([base])) warnings.push(`couldn't fetch ${base}: this is against the clone's last copy of it`);
  const missing = prs
    .filter((x) => !has(x.snap.headSha) && (!x.snap.headOwner || x.snap.headOwner === x.snap.owner))
    .map((x) => x.snap.headRef);
  // One branch gone from the remote fails a fetch of them all.
  if (missing.length && !fetch(missing)) for (const m of missing) fetch([m]);
  if (!has(remote(base))) throw new PrError(`${base} isn't on ${repo.fetch_remote}: name the branch with --base`);

  const items = new Map<number, OrderedPr & { head: string }>();
  for (const { row, snap, under } of prs) {
    const parent = prs.find((x) => x.snap.number === under[0]);
    const from = parent && has(parent.snap.headSha) ? parent.snap.headSha : remote(base);
    const c = has(snap.headSha) ? changes(cwd, from, snap.headSha) : null;
    const notes: string[] = [];
    if (c?.files.length && c.files.every((f) => DOCS.test(f))) notes.push("docs only");
    if (parent) notes.push(`stacked on #${parent.snap.number}`);
    items.set(snap.number, {
      pr: row.key,
      number: snap.number,
      title: snap.title,
      url: snap.url,
      author: snap.author,
      files: c?.files ?? null,
      lines: c?.lines ?? 0,
      stackedOn: parent?.snap.number ?? null,
      notes,
      head: snap.headSha,
    });
  }
  const item = (n: number) => items.get(n) as OrderedPr & { head: string };
  const plain = ({ head: _, ...o }: OrderedPr & { head: string }): OrderedPr => o;

  const blocked: MergeOrder["blocked"] = [];
  const waiting: (OrderedPr & { head: string })[] = [];
  const ready: typeof prs = [];
  const queued: (OrderedPr & { head: string })[] = [];
  for (const x of prs) {
    const o = item(x.snap.number);
    const merges = canMerge(x.snap);
    if (x.snap.queued) queued.push(o);
    else if (!merges && prStage(x.snap) === "needs_review") waiting.push(o);
    else if (!merges) blocked.push({ ...plain(o), why: whyBlocked(x.row, x.snap) });
    else if (!o.files)
      blocked.push({ ...plain(o), why: "ready, but its head isn't in the clone (a fork's branch, or gone), so it can't be test-merged" });
    else {
      if (prStage(x.snap) === "feedback") o.notes.push("has an open review thread");
      if (o.stackedOn !== null) o.notes.push(`may need a rebase if #${o.stackedOn} is squash-merged`);
      ready.push(x);
    }
  }

  const shared = (a: OrderedPr, b: OrderedPr) => (a.files ?? []).filter((f) => b.files?.includes(f));
  const inStack = new Set(ready.flatMap((x) => (x.under.length ? [x.snap.number, ...x.under] : [])));
  const overlaps = (n: number) => ready.some((y) => y.snap.number !== n && shared(item(n), item(y.snap.number)).length > 0);
  const rank = (n: number) => (inStack.has(n) ? 0 : overlaps(n) ? 2 : 1);
  ready.sort(
    (a, b) =>
      rank(a.snap.number) - rank(b.snap.number) ||
      a.under.length - b.under.length ||
      item(a.snap.number).lines - item(b.snap.number).lines ||
      a.snap.number - b.snap.number,
  );

  const tip = git(cwd, ["rev-parse", remote(base)]).stdout.trim();
  let merged = tip;
  for (const q of [...queued].sort((a, b) => a.number - b.number)) {
    const next = q.files ? testMerge(cwd, merged, q.head) : null;
    if (next) merged = next;
    else q.notes.push("not counted in the test merges: it doesn't merge onto the others in the queue, or its head isn't in the clone");
  }
  const order: (OrderedPr & { head: string })[] = [];
  const rebase: MergeOrder["rebase"] = [];
  /** What's on the base by the time the next one merges. */
  const landed = () => [...queued.filter((q) => q.files), ...order];
  /** The merged PRs a head conflicts with on its own; all that share a file with it when only the sum does. */
  const culprits = (o: OrderedPr & { head: string }) => {
    const near = landed().filter((m) => shared(o, m).length);
    const alone = near.filter((m) => !testMerge(cwd, m.head, o.head));
    return (alone.length ? alone : near.length ? near : landed()).map((m) => m.number);
  };
  for (const x of ready) {
    const o = item(x.snap.number);
    const stuck = x.under.find((n) => ![...queued, ...order].some((m) => m.number === n));
    if (stuck !== undefined) {
      const late = rebase.some((r) => r.number === stuck);
      blocked.push({ ...plain(o), why: `stacked on #${stuck}, which ${late ? "needs a rebase first" : "isn't ready"}` });
      continue;
    }
    const next = testMerge(cwd, merged, o.head);
    if (next) {
      for (const m of landed().filter((y) => y.number !== o.stackedOn)) {
        const f = shared(o, m);
        if (f.length) o.notes.push(`shares ${f[0]}${f.length > 1 ? ` and ${f.length - 1} more` : ""} with #${m.number}, merges cleanly`);
      }
      merged = next;
      order.push(o);
    } else if (!testMerge(cwd, tip, o.head)) blocked.push({ ...plain(o), why: `conflicts with ${base} as it is now` });
    else rebase.push({ ...plain(o), after: culprits(o) });
  }
  for (const o of waiting) {
    if (!o.files) o.notes.push("not test-merged: its head isn't in the clone");
    else if (!testMerge(cwd, merged, o.head))
      o.notes.push(testMerge(cwd, tip, o.head) ? `will need a rebase after ${list(culprits(o))}` : `conflicts with ${base} as it is now`);
  }
  return {
    base,
    readAt: prs.length ? Math.min(...prs.map((x) => x.readAt)) : null,
    queued: queued.map(plain),
    order: order.map(plain),
    rebase,
    needsApproval: waiting.map(plain),
    blocked,
    warnings,
  };
}

/** The order in words. */
export function orderText(o: MergeOrder): string {
  const line = (p: OrderedPr, extra: string[] = []) =>
    `#${p.number}  ${p.title.slice(0, 60)}${[...extra, ...p.notes].map((n) => `  · ${n}`).join("")}`;
  const part = (title: string, lines: string[]) => (lines.length ? [`${title}\n${lines.map((l) => `  ${l}`).join("\n")}`] : []);
  return [
    ...part(
      "In the merge queue (these land first)",
      o.queued.map((p) => line(p)),
    ),
    ...(o.order.length
      ? part(
          "Merge now, in this order",
          o.order.map((p, i) => `${i + 1}. ${line(p)}`),
        )
      : [`Nothing is ready to merge into ${o.base}.`]),
    ...part(
      "Needs a rebase once others merge",
      o.rebase.map((p) => line(p, [`after ${list(p.after)}`])),
    ),
    ...part(
      "Needs approval",
      o.needsApproval.map((p) => line(p)),
    ),
    ...part(
      "Blocked",
      o.blocked.map((p) => line(p, [p.why])),
    ),
    ...o.warnings.map((w) => `Note: ${w}`),
  ].join("\n\n");
}
