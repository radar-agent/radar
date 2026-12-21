// Trunks: local branches that collect landed work (tickets that land locally, src/pool/land.ts) and go to the remote as
// one pull request. Every way a trunk moves is a `radar trunk <verb>` that says what moves and whether history is
// rewritten; raw `git push` stays refused for agents (src/policy/policy.ts), so these are the only push paths, and
// each records an event with the commits before and after.
//
//   create            a local trunk from the base, registered
//   status            ahead and behind (local, the remote's trunk, the remote's base), landed and waiting tickets
//   land              a ticket's own commits onto its trunk (also a done ticket that never landed)
//   land-branch       the same for any branch (a restored or old one, no live ticket)
//   pull-fast-forward the remote's trunk into the local one, when someone else pushed (fast-forward only)
//   push-fast-forward the local trunk to the remote, only when the remote is behind (never rewrites)
//   open-pr           the trunk's one pull request into the base, opened or found, and followed
//   rebase-onto-base  the local trunk rebased onto the remote's base, its queued tickets' branches with it (rewrites)
//   push-rebased      rebase-onto-base, then a force-push with lease, local trunk moved to match (rewrites)
//   adopt             the trunk replaced with a commit rebased elsewhere (a worker's branch): force-push with lease,
//                     local trunk and queued tickets moved to match (rewrites)
//   assign            a ticket owns a trunk: its worker may land-branch onto it and push-fast-forward it
//
// Who may: the person, anything. The lead: all of it, but a push only when the repo's trunk_push isn't ask, and a
// rewrite only with --ask naming a question the person answered "yes" to, or when trunk_push is rewrite-with-lease. A worker:
// status, and land-branch and push-fast-forward on the trunk its ticket owns (the push under the same setting).
// Every push refuses rather than guesses: a diverged remote, a dirty checkout of the trunk, the repo's pre-push hook
// failing (its full output kept), a rewrite while a ticket runs on the trunk. Each refusal says which.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Actor, type Db, event } from "../data/db.ts";
import { landedOnto, trunkAsk } from "../data/queries/pool.ts";
import * as tickets from "../data/tables/tickets.ts";
import * as trunks from "../data/tables/trunks.ts";
import type { Forge } from "../forge/forge.ts";
import { prKey } from "../forge/forge.ts";
import { forgeRepo } from "../forge/hosts.ts";
import type { Config } from "../lib/config.ts";
import type { Home } from "../lib/home.ts";
import type { Logger } from "../lib/log.ts";
import { nowMs } from "../lib/time.ts";
import { adoptPr, forgePush, prOpening } from "../prs/prs.ts";
import { getTicket, listTickets, type Ticket } from "../tasks/tickets.ts";
import { git, refExists } from "./git.ts";
import { checkedOutAt, LandError, type Landed, landCommits, landTicket } from "./land.ts";
import { withCommitCheckout } from "./pool.ts";
import { findRepo, listRepos, type Repo } from "./repos.ts";
import { remotesFor, ticketCommits } from "./ship.ts";

export class TrunkError extends Error {
  override name = "TrunkError";
}

export type TrunkCtx = { db: Db; home: Home; cfg: Config; log: Logger; actor: Actor };
type Who = { kind: "person" } | { kind: "lead" } | { kind: "worker"; ticket: string } | { kind: "agent" };
const whoIs = (actor: Actor): Who =>
  actor.startsWith("human:") || actor === "cli"
    ? { kind: "person" }
    : actor === "agent:lead"
      ? { kind: "lead" }
      : actor.startsWith("agent:worker-")
        ? { kind: "worker", ticket: actor.slice("agent:worker-".length) }
        : { kind: "agent" };

/** A trunk: its repo and name. Any local branch but the repo's base (work never lands on master this way). */
export function findTrunk(db: Db, name: string, repoName?: string): { repo: Repo; name: string } {
  const repos = repoName
    ? [findRepo(db, repoName)].filter((r): r is Repo => !!r)
    : listRepos(db).filter((r) => refExists(r.path, `refs/heads/${name}`));
  if (repoName && !repos.length) throw new TrunkError(`no repo ${repoName}`);
  if (!repos.length) throw new TrunkError(`no repo has a local branch ${name} (radar trunk create ${name} --repo <repo>)`);
  if (repos.length > 1) throw new TrunkError(`${repos.map((r) => r.name).join(" and ")} both have a branch ${name}: say which with --repo`);
  const repo = repos[0] as Repo;
  if (name === repo.base)
    throw new TrunkError(`${name} is ${repo.name}'s base: a trunk is a branch of its own that goes to ${name} as a pull request`);
  if (!refExists(repo.path, `refs/heads/${name}`))
    throw new TrunkError(`${repo.name} has no local branch ${name} (radar trunk create ${name} --repo ${repo.name})`);
  return { repo, name };
}

const remoteOf = (r: Repo) => r.push_remote ?? r.fetch_remote;
const g = (r: Repo, args: string[], cwd = r.path) => git(cwd, args, 300_000);
const sha = (r: Repo, ref: string) => g(r, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]).stdout.trim() || null;
const ancestor = (r: Repo, a: string, b: string) => g(r, ["merge-base", "--is-ancestor", a, b]).ok;
const counts = (r: Repo, a: string, b: string) => {
  const [left = "0", right = "0"] = g(r, ["rev-list", "--left-right", "--count", `${a}...${b}`])
    .stdout.trim()
    .split(/\s+/);
  return { ahead: Number(left), behind: Number(right) };
};

/** The remote's copy of the trunk, fetched now (null when the remote has none). */
function fetchTrunk(r: Repo, name: string): string | null {
  const remote = remoteOf(r);
  const f = g(r, ["fetch", "--quiet", remote, `+refs/heads/${name}:refs/remotes/${remote}/${name}`]);
  if (!f.ok && !/couldn't find remote ref|not our ref/i.test(f.stderr))
    throw new TrunkError(`couldn't fetch ${name} from ${remote}: ${f.stderr.trim().split("\n").at(-1)}`);
  return f.ok ? sha(r, `refs/remotes/${remote}/${name}`) : null;
}
function fetchBase(r: Repo): string {
  g(r, ["fetch", "--quiet", r.fetch_remote, `+refs/heads/${r.base}:refs/remotes/${r.fetch_remote}/${r.base}`]);
  const s = sha(r, `refs/remotes/${r.fetch_remote}/${r.base}`) ?? sha(r, `refs/heads/${r.base}`);
  if (!s) throw new TrunkError(`can't find ${r.base} on ${r.fetch_remote} or locally`);
  return s;
}

function mayPush(c: TrunkCtx, t: { repo: Repo; name: string }): void {
  const w = whoIs(c.actor);
  if (w.kind === "person") return;
  if (w.kind === "worker") mustOwn(c.db, w.ticket, t.name);
  // "radar": the fast-forward after landPassed, under the repo's trunk_push like the lead.
  else if (w.kind !== "lead" && c.actor !== "radar") throw new TrunkError("pushing a trunk is the lead's or the person's");
  if (t.repo.trunk_push === "ask")
    throw new TrunkError(
      `${t.repo.name}'s trunk_push is ask: the person pushes its trunks. Ask them (radar ask "push ${t.name}?" …), or they can let Radar fast-forward after landing: radar repo set ${t.repo.name} --trunk-push fast-forward-after-land`,
    );
}
function mustOwn(db: Db, ticket: string, trunk: string): void {
  const t = getTicket(db, ticket);
  if (t?.owns_trunk !== trunk)
    throw new TrunkError(
      `${ticket} doesn't own ${trunk}: only the lead or the person moves it (radar trunk assign ${ticket} ${trunk} gives a ticket's worker that)`,
    );
}
function mayLand(c: TrunkCtx, trunk: string): void {
  const w = whoIs(c.actor);
  if (w.kind === "worker") mustOwn(c.db, w.ticket, trunk);
  else if (w.kind === "agent") throw new TrunkError("landing on a trunk is the lead's or the person's");
}
function mayLead(c: TrunkCtx, what: string): void {
  const w = whoIs(c.actor);
  if (w.kind !== "person" && w.kind !== "lead")
    throw new TrunkError(`${what} is the lead's or the person's: hand back, and say what's needed`);
}
/** A rewrite needs the person: themselves; the lead holding a question they answered with its first option; or the
 *  lead on a repo whose trunk_push is rewrite-with-lease (the person's standing yes). Never a worker. */
function mayRewrite(c: TrunkCtx, t: { repo: Repo; name: string }, askId: string | undefined): void {
  const trunk = t.name;
  const w = whoIs(c.actor);
  if (w.kind === "person") return;
  if (w.kind !== "lead") throw new TrunkError("rewriting a trunk's history is the person's call: a worker never does it");
  if (t.repo.trunk_push === "rewrite-with-lease" && !askId) return;
  if (!askId)
    throw new TrunkError(
      `rewriting ${trunk}'s history needs the person's yes: radar ask "Rebase ${trunk} onto the base and force-push it?" --option "yes | …" --option "no | …", then --ask <id> once they answer (or they let you, for the repo: radar repo set ${t.repo.name} --trunk-push rewrite-with-lease)`,
    );
  const a = trunkAsk(c.db, askId);
  if (!a) throw new TrunkError(`no ask ${askId}`);
  if (a.status !== "answered" || !a.answered_by?.startsWith("human:")) throw new TrunkError(`${askId} isn't answered by the person yet`);
  if (a.choice !== 0) throw new TrunkError(`${askId} wasn't answered yes (its first option)`);
  if (!`${a.question} ${a.context}`.includes(trunk)) throw new TrunkError(`${askId} isn't about ${trunk}`);
}

export function createTrunk(c: TrunkCtx, name: string, repoName: string, from?: string): { repo: string; name: string; at: string } {
  mayLead(c, "making a trunk");
  const repo = findRepo(c.db, repoName);
  if (!repo) throw new TrunkError(`no repo ${repoName}`);
  if (name === repo.base) throw new TrunkError(`${name} is ${repo.name}'s base`);
  if (!g(repo, ["check-ref-format", "--branch", name]).ok) throw new TrunkError(`${name} isn't a valid branch name`);
  if (refExists(repo.path, `refs/heads/${name}`))
    throw new TrunkError(`${repo.name} already has a branch ${name} (radar trunk status ${name})`);
  const start = from ? (sha(repo, from) ?? sha(repo, `${repo.fetch_remote}/${from}`)) : fetchBase(repo);
  if (!start) throw new TrunkError(`can't find ${from} in ${repo.name}`);
  g(repo, ["branch", "--no-track", name, start]);
  trunks.insert(c.db, { repo: repo.name, name, base: repo.base, pr: null, created_by: c.actor, created_at: nowMs() }, { or: "replace" });
  event(c.db, c.actor, "trunk_created", null, { repo: repo.name, trunk: name, at: start });
  return { repo: repo.name, name, at: start };
}

export type TrunkStatus = {
  repo: string;
  name: string;
  local: string;
  remote: string | null;
  base: string;
  vsRemote: { ahead: number; behind: number } | null;
  vsBase: { ahead: number; behind: number };
  landed: { ticket: string; title: string; commits: number; at: number }[];
  waiting: { ticket: string; title: string; status: string }[];
  running: string[];
  pr: string | null;
  trunkPush: string;
};

export function trunkStatus(c: TrunkCtx, name: string, repoName?: string): TrunkStatus {
  const t = findTrunk(c.db, name, repoName);
  const r = t.repo;
  const local = sha(r, `refs/heads/${name}`) as string;
  const remote = fetchTrunk(r, name);
  const base = fetchBase(r);
  const landed = landedOnto(c.db, name).map((e) => ({
    ticket: e.ticket,
    title: getTicket(c.db, e.ticket)?.title ?? "",
    commits: (JSON.parse(e.payload) as Landed).commits.length,
    at: e.at,
  }));
  const done = new Set(landed.map((l) => l.ticket));
  const onIt = listTickets(c.db, {}).filter((x) => x.repo === r.name && (x.base === name || x.owns_trunk === name));
  return {
    repo: r.name,
    name,
    local,
    remote,
    base,
    trunkPush: r.trunk_push,
    vsRemote: remote ? counts(r, local, remote) : null,
    vsBase: counts(r, local, base),
    landed,
    // Finished and not landed: real work of its own still to land, not a branch with nothing on it.
    waiting: onIt
      .filter(
        (x) =>
          !done.has(x.id) &&
          (x.status === "review" || x.status === "done") &&
          x.branch &&
          refExists(r.path, `refs/heads/${x.branch}`) &&
          ticketCommits(r.path, x, name, remotesFor(r, name)).length > 0,
      )
      .map((x) => ({ ticket: x.id, title: x.title, status: x.status })),
    running: onIt.filter((x) => x.status === "in_progress" && x.claimed_by).map((x) => x.id),
    pr: trunks.get(c.db, { repo: r.name, name })?.pr ?? null,
  };
}

/** A ticket's own commits onto its trunk (radar land). */
export function landOnTrunk(c: TrunkCtx, ticket: string, onto?: string): Landed {
  const t = getTicket(c.db, ticket);
  if (!t) throw new TrunkError(`no ticket ${ticket}`);
  const target = onto ?? t.base ?? findRepo(c.db, t.repo ?? "")?.base ?? "";
  mayLand(c, target);
  return landTicket(c.db, c.actor, ticket, { ...(onto ? { onto } : {}) });
}

/** Any branch's own commits onto a trunk: a restored or old branch with no live ticket. */
export function landBranch(c: TrunkCtx, branch: string, onto: string, repoName?: string): Landed {
  const t = findTrunk(c.db, onto, repoName);
  mayLand(c, onto);
  const landed = landCommits(t.repo.path, remotesFor(t.repo, onto), branch, onto, `radar trunk land-branch ${branch}`);
  const w = whoIs(c.actor);
  event(c.db, c.actor, "landed", w.kind === "worker" ? w.ticket : null, { ...landed, branch, repo: t.repo.name });
  return landed;
}

/** The remote's trunk into the local one, fast-forward only. */
export function pullFastForward(c: TrunkCtx, name: string, repoName?: string): { from: string; to: string } {
  const t = findTrunk(c.db, name, repoName);
  mayLead(c, "pulling a trunk");
  const r = t.repo;
  const remote = fetchTrunk(r, name);
  if (!remote) throw new TrunkError(`${remoteOf(r)} has no ${name} yet: nothing to pull (push-fast-forward puts it there)`);
  const local = sha(r, `refs/heads/${name}`) as string;
  if (local === remote || ancestor(r, remote, local)) return { from: local, to: local };
  if (!ancestor(r, local, remote)) {
    const n = counts(r, local, remote);
    throw new TrunkError(
      `${name} has diverged from ${remoteOf(r)}'s: ${n.ahead} commit(s) only here, ${n.behind} only there. A fast-forward can't join them; the person decides (push-rebased rewrites the remote to match this one)`,
    );
  }
  moveLocal(r, name, local, remote, "radar trunk pull-fast-forward");
  event(c.db, c.actor, "trunk_pulled", null, { repo: r.name, trunk: name, from: local, to: remote });
  return { from: local, to: remote };
}

/** Moves a local branch from `from` to `to`: in the worktree that has it checked out (it must be clean), or by
 *  compare-and-swap. */
function moveLocal(r: Repo, name: string, from: string, to: string, why: string, rewrite = false): void {
  const holder = checkedOutAt(r.path, name);
  if (holder) {
    if (g(r, ["status", "--porcelain", "--untracked-files=no"], holder).stdout.trim())
      throw new TrunkError(`${name} is checked out at ${holder} with uncommitted changes: commit or stash them first`);
    const m = rewrite ? g(r, ["reset", "--keep", to], holder) : g(r, ["merge", "--quiet", "--ff-only", to], holder);
    if (!m.ok) throw new TrunkError(`couldn't move ${name} at ${holder}: ${m.stderr.trim().split("\n").at(-1)}`);
  } else if (!g(r, ["update-ref", "-m", why, `refs/heads/${name}`, to, from]).ok)
    throw new TrunkError(`${name} moved meanwhile: try again`);
}

/** The local trunk to the remote, only when the remote is behind it. Never rewrites. */
export function pushFastForward(c: TrunkCtx, name: string, repoName?: string): { from: string | null; to: string; pushed: boolean } {
  const t = findTrunk(c.db, name, repoName);
  mayPush(c, t);
  const r = t.repo;
  const remote = fetchTrunk(r, name);
  const local = sha(r, `refs/heads/${name}`) as string;
  if (remote === local) return { from: remote, to: local, pushed: false };
  if (remote && !ancestor(r, remote, local)) {
    const n = counts(r, local, remote);
    throw new TrunkError(
      ancestor(r, local, remote)
        ? `${remoteOf(r)}'s ${name} is ahead of this one (${n.behind} commit(s)): someone else pushed. radar trunk pull-fast-forward ${name} first`
        : `${name} has diverged from ${remoteOf(r)}'s: ${n.ahead} commit(s) only here, ${n.behind} only there. Not pushed; the person decides (push-rebased rewrites it, after their yes)`,
    );
  }
  const wip = g(r, [
    "log",
    "--format=%H %B",
    remote ? `${remote}..${local}` : local,
    ...(remote ? [] : [`^refs/remotes/${r.fetch_remote}/${r.base}`]),
  ]).stdout;
  if (/Radar-WIP: true/.test(wip)) throw new TrunkError(`${name} has Radar's WIP commits: fold them into real commits before it's pushed`);
  pushFrom(c, r, local, [remoteOf(r), `${local}:refs/heads/${name}`], name);
  event(c.db, c.actor, "trunk_pushed", null, { repo: r.name, trunk: name, from: remote, to: local, how: "fast-forward" });
  return { from: remote, to: local, pushed: true };
}

/** Pushes from a checkout of `commit`, so the repo's pre-push hook checks what's being pushed with the repo's tools. */
function pushFrom(c: TrunkCtx, r: Repo, commit: string, args: string[], what: string): void {
  try {
    withCommitCheckout({ db: c.db, home: c.home, log: c.log, actor: c.actor, budget: c.cfg.budget }, r.name, commit, (slot) =>
      forgePush({ db: c.db, home: c.home, cfg: c.cfg }, slot.path, args, what),
    );
  } catch (e) {
    throw new TrunkError((e as Error).message);
  }
}

/** The local trunk rebased onto the remote's base; the queued tickets' branches cut from it follow it. Rewrites. */
export function rebaseOntoBase(
  c: TrunkCtx,
  name: string,
  o: { repo?: string; ask?: string } = {},
): { from: string; to: string; tickets: { ticket: string; ok: boolean; why?: string }[] } {
  const t = findTrunk(c.db, name, o.repo);
  mayRewrite(c, t, o.ask);
  return rebase(c, t.repo, name);
}

function notRunning(c: TrunkCtx, r: Repo, name: string): void {
  const running = listTickets(c.db, { status: ["in_progress"] }).filter(
    (x) => x.claimed_by && x.repo === r.name && (x.base === name || x.owns_trunk === name),
  );
  if (running.length)
    throw new TrunkError(
      `${running.map((x) => x.id).join(", ")} ${running.length === 1 ? "is" : "are"} running on ${name}: rewriting it now would pull it from under ${running.length === 1 ? "it" : "them"}. Wait for the hand-back`,
    );
}

function rebase(
  c: TrunkCtx,
  r: Repo,
  name: string,
): { from: string; to: string; tickets: { ticket: string; ok: boolean; why?: string }[] } {
  notRunning(c, r, name);
  const base = fetchBase(r);
  const from = sha(r, `refs/heads/${name}`) as string;
  const to = inWorktree(r, from, (wt) => {
    const rb = g(r, ["-c", "core.hooksPath=/dev/null", "rebase", base], wt);
    if (!rb.ok) {
      const conflicts = g(r, ["diff", "--name-only", "--diff-filter=U"], wt).stdout.trim().split("\n").filter(Boolean);
      g(r, ["rebase", "--abort"], wt);
      throw new TrunkError(
        `${name} doesn't rebase cleanly onto ${r.fetch_remote}/${r.base}${conflicts.length ? `: conflicts in ${conflicts.join(", ")}` : ""}. Nothing changed`,
      );
    }
    return g(r, ["rev-parse", "HEAD"], wt).stdout.trim();
  });
  moveLocal(r, name, from, to, "radar trunk rebase-onto-base", true);
  const tickets = follow(c, r, name, from, to);
  event(c.db, c.actor, "trunk_rebased", null, { repo: r.name, trunk: name, from, to, onto: base, tickets });
  return { from, to, tickets };
}

/** The tickets waiting to run on a trunk that moved from `from` to `to`: their own commits onto the new trunk, so they
 *  start from it. One that doesn't move cleanly is left as it was, and says why. */
function follow(c: TrunkCtx, r: Repo, name: string, from: string, to: string): { ticket: string; ok: boolean; why?: string }[] {
  const tickets: { ticket: string; ok: boolean; why?: string }[] = [];
  for (const x of listTickets(c.db, { status: ["todo", "backlog", "review"] }).filter(
    (x) => x.repo === r.name && x.base === name && x.branch && refExists(r.path, `refs/heads/${x.branch}`),
  )) {
    const branch = x.branch as string;
    const head = sha(r, `refs/heads/${branch}`) as string;
    try {
      const moved = inWorktree(r, head, (wt) => {
        const rb = g(r, ["-c", "core.hooksPath=/dev/null", "rebase", "--onto", to, from], wt);
        if (!rb.ok) {
          g(r, ["rebase", "--abort"], wt);
          throw new TrunkError("conflicts: left as it was");
        }
        return g(r, ["rev-parse", "HEAD"], wt).stdout.trim();
      });
      if (!g(r, ["update-ref", `refs/heads/${branch}`, moved, head]).ok) throw new TrunkError("it moved meanwhile");
      tickets.push({ ticket: x.id, ok: true });
    } catch (e) {
      tickets.push({ ticket: x.id, ok: false, why: (e as Error).message });
    }
  }
  return tickets;
}

function inWorktree<T>(r: Repo, at: string, fn: (wt: string) => T): T {
  const tmp = mkdtempSync(join(tmpdir(), "radar-trunk-"));
  const wt = join(tmp, "wt");
  try {
    if (!g(r, ["worktree", "add", "--quiet", "--detach", wt, at]).ok) throw new TrunkError(`couldn't make a worktree at ${at.slice(0, 9)}`);
    return fn(wt);
  } finally {
    g(r, ["worktree", "remove", "--force", wt]);
    rmSync(tmp, { recursive: true, force: true });
    g(r, ["worktree", "prune"]);
  }
}

/** rebase-onto-base, then the remote's trunk replaced with it (force with lease on what was read), the local trunk
 *  already matching. Rewrites the remote. */
export function pushRebased(c: TrunkCtx, name: string, o: { repo?: string; ask?: string } = {}): { from: string | null; to: string } {
  const t = findTrunk(c.db, name, o.repo);
  mayRewrite(c, t, o.ask);
  const r = t.repo;
  const remote = fetchTrunk(r, name);
  const { to } = rebase(c, r, name);
  pushFrom(c, r, to, [`--force-with-lease=refs/heads/${name}:${remote ?? ""}`, remoteOf(r), `${to}:refs/heads/${name}`], name);
  event(c.db, c.actor, "trunk_pushed", null, { repo: r.name, trunk: name, from: remote, to, how: "rebased" });
  return { from: remote, to };
}

/** The trunk replaced with a version of it made elsewhere (a worker's rebase with its conflicts resolved): force-pushed
 *  with a lease on what was just read, then the local trunk and the tickets queued on it follow. Rewrites, so it needs
 *  the person's yes like push-rebased. Refuses when unpushed local commits are missing from the new commit (by
 *  subject). */
export function adoptTrunk(
  c: TrunkCtx,
  name: string,
  fromRef: string,
  o: { repo?: string; ask?: string } = {},
): { from: string | null; to: string; tickets: { ticket: string; ok: boolean; why?: string }[] } {
  const t = findTrunk(c.db, name, o.repo);
  mayRewrite(c, t, o.ask);
  const r = t.repo;
  const to = sha(r, fromRef);
  if (!to) throw new TrunkError(`no commit ${fromRef} in ${r.path}`);
  notRunning(c, r, name);
  const base = fetchBase(r);
  const remote = fetchTrunk(r, name);
  const local = sha(r, `refs/heads/${name}`) as string;
  if (!g(r, ["merge-base", to, local]).ok) throw new TrunkError(`${fromRef} shares no history with ${name}: that's not a version of it`);
  const wip = g(r, ["log", "--format=%H %B", `${base}..${to}`]).stdout;
  if (/Radar-WIP: true/.test(wip))
    throw new TrunkError(`${fromRef} has Radar's WIP commits: fold them into real commits before it's pushed`);
  const subjects = (range: string) => g(r, ["log", "--no-merges", "--format=%s", range]).stdout.split("\n").filter(Boolean);
  const kept = new Set(subjects(`${base}..${to}`));
  const unpushed = remote
    ? g(r, ["log", "--no-merges", "--format=%h %s", `${remote}..${local}`, `^${base}`])
        .stdout.split("\n")
        .filter(Boolean)
    : [];
  const lost = unpushed.filter((l) => !kept.has(l.slice(l.indexOf(" ") + 1)));
  if (lost.length)
    throw new TrunkError(
      `${name} has ${lost.length} commit(s) here, not on ${remoteOf(r)}, that ${fromRef} doesn't have (${lost.slice(0, 5).join("; ")}${lost.length > 5 ? "; …" : ""}): adopting it would drop them. Land them onto ${fromRef} first, or rebase it again`,
    );
  if (remote !== to)
    pushFrom(c, r, to, [`--force-with-lease=refs/heads/${name}:${remote ?? ""}`, remoteOf(r), `${to}:refs/heads/${name}`], name);
  if (local !== to) moveLocal(r, name, local, to, `radar trunk adopt ${fromRef}`, true);
  const tickets = local !== to ? follow(c, r, name, local, to) : [];
  event(c.db, c.actor, "trunk_pushed", null, {
    repo: r.name,
    trunk: name,
    from: remote,
    to,
    how: "adopted",
    source: fromRef,
    local_was: local,
    tickets,
  });
  return { from: remote, to, tickets };
}

/** The trunk's one pull request into the base: found if open, else opened (the trunk must be on the remote first),
 *  and followed by the PR follower like Radar's own. */
export function openTrunkPr(
  c: TrunkCtx,
  forge: Forge,
  name: string,
  o: { repo?: string; title?: string; body?: string; draft?: boolean } = {},
): { url: string; created: boolean } {
  const t = findTrunk(c.db, name, o.repo);
  mayLead(c, "opening a trunk's pull request");
  const r = t.repo;
  const fr = forgeRepo(r, c.cfg);
  if (!fr) throw new TrunkError(`${r.name}'s remote isn't on a git host Radar opens pull requests on (radar forge list)`);
  const remote = fetchTrunk(r, name);
  const local = sha(r, `refs/heads/${name}`) as string;
  if (!remote) throw new TrunkError(`${remoteOf(r)} has no ${name} yet: radar trunk push-fast-forward ${name} first`);
  if (remote !== local)
    throw new TrunkError(`${remoteOf(r)}'s ${name} isn't this one (${counts(r, local, remote).ahead} commit(s) not pushed): push it first`);
  const found = forge.repoForPr(fr.owner, fr.name, name);
  let pr = found.open;
  if (!pr) {
    const landed = trunkStatus(c, name, r.name).landed;
    // By title: the tickets' ids stay inside Radar (docs/plans/trackers.md).
    const said = prOpening({
      db: c.db,
      cfg: c.cfg,
      repo: r,
      head: name,
      tickets: landed.map((l) => getTicket(c.db, l.ticket)).filter((x): x is Ticket => x !== null),
      title: o.title ?? name,
      body: o.body ?? [`Work landed on \`${name}\`:`, "", ...landed.map((l) => `- ${l.title}`)].join("\n"),
    });
    const opened = forge.openPr({
      repositoryId: found.id,
      base: r.base || found.defaultBranch,
      head: name,
      title: said.title,
      body: said.body,
      draft: o.draft ?? false,
    });
    pr = { number: opened.number, url: opened.url };
  }
  adoptPr(c.db, c.actor, { owner: fr.owner, name: fr.name, number: pr.number }, r.name);
  trunks.upsertPr(c.db, {
    repo: r.name,
    name,
    base: r.base,
    pr: prKey({ owner: fr.owner, name: fr.name, number: pr.number }),
    created_by: c.actor,
    created_at: nowMs(),
  });
  event(c.db, c.actor, "trunk_pr", null, { repo: r.name, trunk: name, url: pr.url, created: !found.open });
  return { url: pr.url, created: !found.open };
}

/** A ticket owns a trunk: its worker may land other branches onto it and fast-forward it (under trunk_push). */
export function assignTrunk(c: TrunkCtx, ticket: string, name: string | null): Ticket {
  mayLead(c, "giving a ticket a trunk");
  const t = getTicket(c.db, ticket);
  if (!t) throw new TrunkError(`no ticket ${ticket}`);
  if (name) findTrunk(c.db, name, t.repo ?? undefined);
  tickets.patch(c.db, ticket, { owns_trunk: name, updated_at: nowMs() });
  event(c.db, c.actor, "trunk_assigned", ticket, { trunk: name });
  return getTicket(c.db, ticket) as Ticket;
}

export { LandError };
