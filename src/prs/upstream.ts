// Checks that fail outside a PR: on its base's latest build, or on enough other open PRs into the same base that the
// cause is the base or the CI, not this PR's change. No round on the PR can fix such a check, so it's shown, and no
// round or step-back is spent on it until it stops failing there.
import type { Db } from "../data/db.ts";
import * as prs from "../data/tables/prs.ts";
import { fails, type PrSnap } from "../forge/forge.ts";
import { baseBuildOf } from "./closeout.ts";

/** How many other open PRs into the same base must fail a check before it counts as failing upstream. */
export const UPSTREAM_PEERS = 3;

/** For a PR, each check name that fails upstream, with where it fails, in words. */
export function failingUpstream(db: Db, row: { key: string; repo: string | null; base_ref: string | null }): Map<string, string> {
  const out = new Map<string, string>();
  if (!row.repo || !row.base_ref) return out;
  const others = prs.list(db, { repo: row.repo }).filter((r) => r.key !== row.key && r.base_ref === row.base_ref);
  // The base's latest settled build: a red one names its failing checks; a later green one clears them.
  const latest = others
    .map((r) => ({ r, b: baseBuildOf(r) }))
    .filter((x) => x.b && (x.b.result === "red" || x.b.result === "green"))
    .sort((a, b) => (b.b?.at ?? 0) - (a.b?.at ?? 0))[0];
  if (latest?.b?.result === "red")
    for (const name of latest.b.failing)
      out.set(name, `${row.base_ref} too (the build of ${(latest.b.sha ?? "").slice(0, 10)} after ${latest.r.key} merged)`);
  const count = new Map<string, number>();
  for (const r of others) {
    if (r.state !== "OPEN") continue;
    const snap = (JSON.parse(r.status) as { snap?: PrSnap }).snap;
    for (const c of snap?.checks ?? []) if (fails(c)) count.set(c.name, (count.get(c.name) ?? 0) + 1);
  }
  for (const [name, n] of count) if (n >= UPSTREAM_PEERS && !out.has(name)) out.set(name, `${n} other open PRs into ${row.base_ref} too`);
  return out;
}
