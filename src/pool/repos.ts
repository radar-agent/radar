// Repos: the clones Radar works in, and how it works in each one. One row per repo in `repos`; the CLI and the UI
// both go through these functions.
//
// Fields
//   name           create-only. Slots, tickets and logs refer to it.
//   path           your own clone. Slots are worktrees of it. Changeable only while the repo has no slots.
//   pool_size      most checkouts at once (1-32). Lowering it trashes free slots above the new size; refused while
//                  one of them is leased.
//   base           branch new work starts from (must exist locally or on fetch_remote).
//   install        argv run in a slot when its lockfile fingerprint changes; null for none.
//   lockfiles      files whose contents make the fingerprint.
//   steps          setup, up, health and down for each checkout (src/pool/steps.ts); {} for none.
//   trunk_push     fast-forward-after-land (default) | ask | rewrite-with-lease (TRUNK_PUSH).
//   fetch          fetch `base` from fetch_remote before starting each ticket.
//   fetch_remote   remote to fetch from (must exist in the clone).
//   push_remote    remote to push ticket branches to; null means Radar never pushes.
//   push_on        never | review | done: when a ticket's branch is pushed (needs push_remote). Never forced.
//   branch_prefix  prefix for new tickets' branches (`radar/`). Existing tickets keep their branch.
//   land           pr | local: how its tickets' work lands by default (LANDS, landing()).
//   land_by        lead (default) | person: who takes local work once its review passes (LAND_BY, landedBy()).
//   ignore_checks  checks the person leaves red (names, * a wildcard): the PR follower reads them as not failing.

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { type Db, event, tx } from "../data/db.ts";
import { parentLand } from "../data/queries/pool.ts";
import * as repos from "../data/tables/repos.ts";
import { nowMs } from "../lib/time.ts";
import { getStream, type StreamTicket, streamOf } from "../tasks/streams.ts";
import { type PoolCtx, PoolError } from "./ctx.ts";
import { git, refExists } from "./git.ts";
import { type Steps, validateSteps } from "./steps.ts";

export const PUSH_ON = ["never", "review", "done"] as const;
export type PushOn = (typeof PUSH_ON)[number];
/** How a ticket's work lands: `pr`, pushed and opened as a pull request once its review passes; `local`, never pushed
 *  and no PR: it waits in review until `radar land` puts its commits on its base (a local trunk). */
export const LANDS = ["pr", "local"] as const;
export type Land = (typeof LANDS)[number];
/** Who takes a local ticket once its review passes: `lead`, assigned to the lead, who lands it on its trunk;
 *  `person`, it waits in the person's inbox. */
export const LAND_BY = ["lead", "person"] as const;
export type LandBy = (typeof LAND_BY)[number];
/** Who may push a trunk without asking the person (src/pool/trunk.ts). fast-forward-after-land (default): the lead, or
 *  a worker whose ticket owns the trunk, may fast-forward it after landing; a rewrite needs the person's yes. ask: only
 *  the person pushes. rewrite-with-lease: the lead may also rebase a trunk and force-push it with a lease. A worker
 *  never rewrites. */
export const TRUNK_PUSH = ["ask", "fast-forward-after-land", "rewrite-with-lease"] as const;
export type TrunkPush = (typeof TRUNK_PUSH)[number];

export type Repo = {
  name: string;
  path: string;
  pool_size: number;
  base: string;
  install: string[] | null;
  lockfiles: string[];
  /** What readies a checkout beyond the install, and tears it down (src/pool/steps.ts). */
  steps: Steps;
  trunk_push: TrunkPush;
  fetch: boolean;
  fetch_remote: string;
  push_remote: string | null;
  push_on: PushOn;
  branch_prefix: string;
  /** standard, or full for a GMP or validated system: every ticket in it runs at full risk (high effort at least). */
  risk: "standard" | "full";
  land: Land;
  land_by: LandBy;
  /** Checks the person leaves red on purpose (names; `*` matches any run of characters): a PR follower reads them as
   *  not failing, so they start no round, step-back or ask, and a PR red only on them reads as green. */
  ignore_checks: string[];
  created_at: number;
  updated_at: number | null;
};

/** How a ticket's work lands, and who said so. A ticket whose base is its own branch (a PR's rounds) has nothing to
 *  land on: its work is the PR's. Otherwise the ticket's own `land`, else the nearest epic above it (parent_of) that
 *  has one, else its stream's (src/tasks/streams.ts), else the repo's. Everything that asks whether work lands locally
 *  (pushing, opening a PR, the landing step, the worker's instructions, the invariants) asks this. */
export function landing(
  db: Db,
  repo: Pick<Repo, "land" | "name">,
  t: StreamTicket & { land?: string | null; branch?: string | null },
): { land: Land; from: string } {
  if (t.branch && t.base === t.branch) return { land: "pr", from: `its own branch, ${t.branch}` };
  if (t.land === "pr" || t.land === "local") return { land: t.land, from: `ticket ${t.id}` };
  let id = t.id;
  for (let i = 0; i < 8; i++) {
    const up = parentLand(db, id);
    if (!up) break;
    if (up.land === "pr" || up.land === "local") return { land: up.land, from: `epic ${up.id}` };
    id = up.id;
  }
  const s = streamOf(db, t).stream;
  const land = s ? getStream(db, s)?.land : null;
  if (s && land) return { land, from: `stream ${s}` };
  return { land: repo.land === "local" ? "local" : "pr", from: `repo ${repo.name}` };
}

/** Who takes a ticket's local work once its review passes, and who said so: its stream's `land_by`, else the repo's. */
export function landedBy(db: Db, repo: Pick<Repo, "land_by" | "name">, t: StreamTicket): { by: LandBy; from: string } {
  const s = streamOf(db, t).stream;
  const by = s ? getStream(db, s)?.land_by : null;
  if (s && by) return { by, from: `stream ${s}` };
  return { by: repo.land_by === "person" ? "person" : "lead", from: `repo ${repo.name}` };
}

/** Whether the person leaves check `name` red in this repo (its `ignore_checks`; `*` matches any run of characters,
 *  case ignored). */
export function ignoresCheck(repo: Pick<Repo, "ignore_checks">, name: string): boolean {
  return (repo.ignore_checks ?? []).some((p) =>
    new RegExp(
      `^${p
        .trim()
        .split("*")
        .map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*")}$`,
      "i",
    ).test(name),
  );
}

/** The fields a patch may change (`name` is create-only). */
export type RepoPatch = Partial<Omit<Repo, "name" | "created_at" | "updated_at">>;

function fromRow(r: repos.RepoRow): Repo {
  return {
    name: String(r.name),
    path: String(r.path),
    pool_size: Number(r.pool_size),
    base: String(r.base),
    install: r.install || null,
    lockfiles: r.lockfiles,
    steps: (r.steps ?? {}) as Steps,
    trunk_push: (r.trunk_push === "ask" || r.trunk_push === "rewrite-with-lease" ? r.trunk_push : "fast-forward-after-land") as TrunkPush,
    fetch: Boolean(r.fetch),
    fetch_remote: String(r.fetch_remote),
    push_remote: r.push_remote == null ? null : String(r.push_remote),
    push_on: String(r.push_on) as PushOn,
    branch_prefix: String(r.branch_prefix),
    risk: r.risk === "full" ? "full" : "standard",
    land: r.land === "local" ? "local" : "pr",
    land_by: r.land_by === "person" ? "person" : "lead",
    ignore_checks: Array.isArray(r.ignore_checks) ? r.ignore_checks.map(String) : [],
    created_at: Number(r.created_at),
    updated_at: r.updated_at == null ? null : Number(r.updated_at),
  };
}

export function findRepo(db: Db, name: string): Repo | null {
  const r = repos.get(db, name);
  return r ? fromRow(r) : null;
}

export function getRepo(db: Db, name: string): Repo {
  const r = findRepo(db, name);
  if (!r) throw new PoolError(`no repo named ${name} (radar repo add)`);
  return r;
}

export function listRepos(db: Db): Repo[] {
  return repos.list(db, {}, { order: [["name", "asc"]] }).map(fromRow);
}

/** The remotes the clone at `path` has. */
export function remotesOf(path: string): string[] {
  const r = git(path, ["remote"]);
  return r.ok ? r.stdout.split("\n").filter(Boolean) : [];
}

/** The top of the git repository `path` is in, symlinks resolved. */
export function toplevel(path: string): string {
  const top = git(resolve(path), ["rev-parse", "--show-toplevel"]);
  if (!top.ok) throw new PoolError(`${resolve(path)} isn't a git repository`);
  return realpathSync(top.stdout.trim());
}

function defaultBranch(path: string, remote: string): string {
  const r = git(path, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`]);
  if (r.ok) return r.stdout.trim().slice(remote.length + 1);
  const cur = git(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return cur.ok ? cur.stdout.trim() : "main";
}

/** Throws a PoolError naming the first field of `r` that doesn't hold. Checks against the clone on disk. */
export function validateRepo(r: Repo): void {
  if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(r.name)) throw new PoolError(`name ${r.name}: use a-z, 0-9, . _ - (max 40)`);
  if (!Number.isInteger(r.pool_size) || r.pool_size < 1 || r.pool_size > 32) throw new PoolError("pool_size is 1..32");
  if (r.risk !== undefined && r.risk !== "standard" && r.risk !== "full") throw new PoolError("risk is standard or full");
  const remotes = remotesOf(r.path);
  if (r.fetch && !remotes.includes(r.fetch_remote))
    throw new PoolError(
      `fetch_remote ${r.fetch_remote} isn't a remote of ${r.path} (has: ${remotes.join(", ") || "none"}); add it, or set fetch false`,
    );
  if (r.push_remote !== null && !remotes.includes(r.push_remote))
    throw new PoolError(`push_remote ${r.push_remote} isn't a remote of ${r.path} (has: ${remotes.join(", ") || "none"})`);
  if (r.land !== undefined && !LANDS.includes(r.land)) throw new PoolError(`land is one of ${LANDS.join(", ")}`);
  if (r.land_by !== undefined && !LAND_BY.includes(r.land_by)) throw new PoolError(`land_by is one of ${LAND_BY.join(", ")}`);
  if (r.trunk_push !== undefined && !TRUNK_PUSH.includes(r.trunk_push))
    throw new PoolError(`trunk_push is one of ${TRUNK_PUSH.join(", ")}`);
  if (!PUSH_ON.includes(r.push_on)) throw new PoolError(`push_on is one of ${PUSH_ON.join(", ")}`);
  if (r.ignore_checks !== undefined && (!Array.isArray(r.ignore_checks) || r.ignore_checks.some((x) => typeof x !== "string" || !x.trim())))
    throw new PoolError('ignore_checks is a list of check names, e.g. ["nightly-audit", "Deploy / *"]');
  if (r.push_on !== "never" && r.push_remote === null) throw new PoolError(`push_on ${r.push_on} needs a push_remote`);
  if (!refExists(r.path, r.base) && !refExists(r.path, `${r.fetch_remote}/${r.base}`))
    throw new PoolError(`base ${r.base} doesn't exist in ${r.path} (locally or on ${r.fetch_remote})`);
  if (!git(r.path, ["check-ref-format", "--branch", `${r.branch_prefix}rd-x`]).ok)
    throw new PoolError(`branch_prefix ${r.branch_prefix} doesn't make valid branch names`);
  if (r.install !== null && (!Array.isArray(r.install) || !r.install.length || !r.install.every((a) => typeof a === "string")))
    throw new PoolError("install is a command (argv) or null");
  if (!Array.isArray(r.lockfiles) || !r.lockfiles.every((f) => typeof f === "string" && f && !f.split("/").includes("..")))
    throw new PoolError("lockfiles is a list of paths inside the repo");
  try {
    validateSteps(r.steps ?? {});
  } catch (e) {
    throw new PoolError((e as Error).message);
  }
}

export type NewRepo = { path: string; name?: string } & RepoPatch;

export function addRepo(c: PoolCtx, a: NewRepo): Repo {
  const path = toplevel(a.path);
  const fetchRemote = a.fetch_remote ?? "origin";
  const fetch = a.fetch ?? remotesOf(path).includes(fetchRemote);
  const r: Repo = {
    name: a.name ?? path.split("/").at(-1)?.toLowerCase() ?? "repo",
    path,
    pool_size: a.pool_size ?? 2,
    base: a.base ?? defaultBranch(path, fetchRemote),
    install: a.install ?? null,
    lockfiles: a.lockfiles ?? ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock", "uv.lock", "Cargo.lock"],
    steps: a.steps ?? {},
    trunk_push: a.trunk_push ?? "fast-forward-after-land",
    fetch,
    fetch_remote: fetchRemote,
    push_remote: a.push_remote ?? null,
    push_on: a.push_on ?? "never",
    branch_prefix: a.branch_prefix ?? "radar/",
    risk: a.risk ?? "standard",
    land: a.land ?? "pr",
    land_by: a.land_by ?? "lead",
    ignore_checks: a.ignore_checks ?? [],
    created_at: nowMs(),
    updated_at: null,
  };
  validateRepo(r);
  if (findRepo(c.db, r.name)) throw new PoolError(`a repo named ${r.name} already exists`);
  if (repos.exists(c.db, { path: r.path })) throw new PoolError(`${r.path} is already added`);
  tx(c.db, () => {
    repos.insert(c.db, {
      name: r.name,
      path: r.path,
      pool_size: r.pool_size,
      base: r.base,
      install: r.install ? r.install : null,
      lockfiles: r.lockfiles,
      fetch: r.fetch ? 1 : 0,
      fetch_remote: r.fetch_remote,
      push_remote: r.push_remote,
      push_on: r.push_on,
      branch_prefix: r.branch_prefix,
      risk: r.risk,
      land: r.land,
      created_at: r.created_at,
      steps: r.steps,
      trunk_push: r.trunk_push,
      land_by: r.land_by,
      ignore_checks: r.ignore_checks,
    });
    event(c.db, c.actor, "repo_created", null, { repo: r.name, ...r });
  });
  c.log.info("repo.create", `added ${r.name} (${r.path}), pool of ${r.pool_size}, base ${r.base}`, { repo: r.name });
  return getRepo(c.db, r.name);
}

export type PushResult = { pushed: boolean; why: string };

/** Pushes the ticket's branch to the repo's push_remote when its push_on policy covers `outcome`. Never forces: a
 * rejected push is reported, not overwritten. `push` does the pushing and throws with why when it fails. */
export function pushTicketBranch(
  c: PoolCtx,
  ticket: { id: string; title: string; labels?: string[]; land?: string | null; repo: string | null; branch: string | null },
  outcome: "review" | "done",
  push: (remote: string, refspec: string) => void,
): PushResult {
  if (!ticket.repo || !ticket.branch) return { pushed: false, why: "no repo or branch" };
  const repo = getRepo(c.db, ticket.repo);
  const l = landing(c.db, repo, ticket);
  if (l.land === "local") return { pushed: false, why: `it lands locally (${l.from})` };
  const covers = repo.push_on === "review" || (repo.push_on === "done" && outcome === "done");
  if (!repo.push_remote || !covers) return { pushed: false, why: `push_on is ${repo.push_on}` };
  const log = c.log.with({ task: ticket.id, repo: repo.name });
  try {
    push(repo.push_remote, `refs/heads/${ticket.branch}:refs/heads/${ticket.branch}`);
  } catch (e) {
    const why = (e as Error).message.slice(0, 4000);
    log.warn("git.push_failed", `push of ${ticket.branch} to ${repo.push_remote} failed: ${why}`);
    event(c.db, c.actor, "push_failed", ticket.id, { remote: repo.push_remote, branch: ticket.branch, why });
    return { pushed: false, why };
  }
  log.info("git.push", `pushed ${ticket.branch} to ${repo.push_remote}`);
  event(c.db, c.actor, "pushed", ticket.id, { remote: repo.push_remote, branch: ticket.branch });
  return { pushed: true, why: "" };
}
