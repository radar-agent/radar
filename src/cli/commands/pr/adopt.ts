// `radar pr adopt <url|o/r#n>`: hand Radar a PR that isn't on its own branch to shepherd. `radar pr takeover` runs the
// same for a PR Radar was reviewing.

import { parsePrRef, prKey } from "../../../forge/forge.ts";
import { forgeRepo } from "../../../forge/hosts.ts";
import { listRepos } from "../../../pool/repos.ts";
import { adoptPr, getPr, PrError, prGaps, prStatus } from "../../../prs/prs.ts";
import { type Args, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import type { Ctx } from "../../context.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT } from "./shared.ts";

export function adopt(c: Ctx, a: Args): number {
  const ref = parsePrRef(need(a.pos[0], "the PR's URL or owner/repo#n"));
  if (!ref) throw new UsageError("a PR URL (https://github.com/o/r/pull/n) or o/r#n");
  const repo = listRepos(c.db).find((r) => forgeRepo(r, c.cfg)?.slug.toLowerCase() === `${ref.owner}/${ref.name}`.toLowerCase());
  if (!repo) throw new PrError(`${ref.owner}/${ref.name} isn't one of Radar's repos (radar repo add <path to your clone>)`);
  const before = getPr(c.db, prKey(ref));
  const fork = before ? prStatus(before)?.snap : null;
  adoptPr(c.db, c.actor, ref, repo.name);
  const forkNote =
    fork?.headOwner && fork.headOwner !== fork.owner
      ? `\nIts branch is on ${fork.headOwner}'s fork: Radar can push to it only if they allow edits from maintainers.`
      : "";
  const gaps = prGaps(c.db, [prKey(ref)]).map((l) => `\n${l}`);
  return out(
    `${before?.kind === "review" ? `Radar stops reviewing ${prKey(ref)} and shepherds it from now on` : `Radar follows ${prKey(ref)} from now on, like its own PRs`}: rebasing onto the base, fixing checks and review findings, replying, and force-pushing with a lease to its branch (prPowers: ${c.cfg.prPowers}). Approving and merging stay yours. The next read is within a minute, or: radar pr sync${forkNote}${gaps.join("")}`,
  );
}

export default defineCommand({
  name: "pr adopt",
  help: "radar pr adopt <url|o/r#n>       hand Radar a PR that isn't on its own branch to shepherd     radar pr drop <url|o/r#n>",
  context: PR_CONTEXT,
  run: adopt,
});
