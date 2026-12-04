// `radar pr push-rebased` (and `radar pr push`, its old name): after rebasing onto the base, force-push with a lease on
// what Radar last read. `radar pr push-fast-forward` pushes new commits on top, never rewriting.
import { dispose, PrError, pushPr, pushPrFastForward } from "../../../github/prs.ts";
import { slotOfTicket } from "../../../pool/pool.ts";
import { listRepos } from "../../../pool/repos.ts";
import { type Args, flag } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import type { Ctx } from "../../context.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, prCtx, scoped } from "./shared.ts";

export function pushCommand(c: Ctx, a: Args, ff: boolean): number {
  const row = scoped(c, a);
  const repo = listRepos(c.db).find((r) => r.name === row.repo);
  if (!repo) throw new PrError(`${row.key}'s repo isn't in Radar`);
  const cwd = flag(a, "pr") ? process.cwd() : (slotOfTicket(c.db, process.env.RADAR_TICKET ?? "")?.path ?? process.cwd());
  const pcx = prCtx(c);
  const sha = ff ? pushPrFastForward(pcx, c.actor, row, cwd, repo) : pushPr(pcx, row, cwd, repo);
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
