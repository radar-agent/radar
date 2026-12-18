// `radar pr push-rebased` (alias `radar pr push`): after rebasing onto the base, force-push with a lease on
// what Radar last read. `radar pr push-fast-forward` pushes new commits on top, never rewriting.

import { slotOfTicket, withCommitCheckout } from "../../../pool/pool.ts";
import { listRepos } from "../../../pool/repos.ts";
import { dispose, PrError, pushPr, pushPrFastForward } from "../../../prs/prs.ts";
import { type Args, flag } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { type Ctx, poolCtx } from "../../context.ts";
import { out } from "../../output.ts";
import { acting, PR_CONTEXT, prCtx } from "./shared.ts";

/** Runs `fn` in the checkout a push goes from. A worker's run on another machine (`RADAR_REMOTE_RUN`) pushed its
 *  commit to this machine's copy of the branch, and the hub names it (`RADAR_PUSH_COMMIT`, src/node/hub.ts): a
 *  checkout of this machine's pool at that commit, so the lease and the repo's pre-push hook run here, with the
 *  repo's packages. Otherwise the worker's own checkout, or with --pr the current folder. */
export function pushCheckout<T>(c: Ctx, a: Args, repo: string, fn: (cwd: string) => T): T {
  if (process.env.RADAR_REMOTE_RUN) {
    const commit = process.env.RADAR_PUSH_COMMIT;
    if (!commit) throw new PrError("the worker machine didn't send the commit to push: run the command again");
    return withCommitCheckout(poolCtx(c), repo, commit, (s) => fn(s.path));
  }
  return fn(flag(a, "pr") ? process.cwd() : (slotOfTicket(c.db, process.env.RADAR_TICKET ?? "")?.path ?? process.cwd()));
}

export function pushCommand(c: Ctx, a: Args, ff: boolean): number {
  const row = acting(c, a);
  const repo = listRepos(c.db).find((r) => r.name === row.repo);
  if (!repo) throw new PrError(`${row.key}'s repo isn't in Radar`);
  const pcx = prCtx(c);
  const sha = pushCheckout(c, a, repo.name, (cwd) => (ff ? pushPrFastForward(pcx, c.actor, row, cwd, repo) : pushPr(pcx, row, cwd, repo)));
  dispose(c.db, row.key, `pushed:${sha}`, "fixed");
  return out(`pushed ${sha.slice(0, 10)} to ${row.head_ref}${ff ? " (fast-forward)" : " (rebased, with a lease)"} (${row.url})`);
}

export default defineCommand({
  name: "pr push-rebased",
  aliases: ["pr push"],
  help: `radar pr push-rebased            after rebasing onto the base: force-push with a lease on what Radar last read
                                 (radar pr push is the old name)`,
  context: PR_CONTEXT,
  run: (c, a) => pushCommand(c, a, false),
});
