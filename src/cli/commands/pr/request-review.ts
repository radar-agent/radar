// `radar pr request-review [<o/r#n>] [<login>]`: request the person's review on someone else's PR that nobody is
// reviewing, or list those PRs; with a login, that person's review on any open PR (src/prs/unreviewed.ts).
import { type Forge, parsePrRef, prKey } from "../../../forge/forge.ts";
import { forgeFor } from "../../../forge/router.ts";
import { local } from "../../../lib/time.ts";
import { repoSlugs } from "../../../prs/prs.ts";
import { requestFrom, requestMine, unreviewed } from "../../../prs/unreviewed.ts";
import { type Args, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import type { Ctx } from "../../context.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, prCtx } from "./shared.ts";

/** The command, with the forge given (a test passes a fake one). */
export function requestReview(c: Ctx, a: Args, gh: Forge = forgeFor(c)): number {
  const slugs = repoSlugs(c).map((x) => x.slug);
  if (!a.pos[0]) {
    const list = unreviewed({ db: c.db, gh }, slugs);
    if (!list.length)
      return out("No open PR by someone else in your repos is without a reviewer (drafts, bots' and strangers' PRs aren't listed).");
    const rows = list.map(
      (p) =>
        `${prKey(p).padEnd(28)} ${p.author.login.padEnd(16)} ${local(Temporal.Instant.from(p.createdAt).epochMilliseconds)}  ${p.title.slice(0, 70)}`,
    );
    return out(`Nobody is reviewing these. Request your review with radar pr request-review <o/r#n>:\n${rows.join("\n")}`);
  }
  const ref = parsePrRef(a.pos[0]);
  if (!ref) throw new UsageError("a PR: owner/repo#n or its URL");
  if (!slugs.some((s) => s.toLowerCase() === `${ref.owner}/${ref.name}`.toLowerCase()))
    throw new UsageError(`${ref.owner}/${ref.name} isn't one of Radar's repos (radar repo add <path to your clone>)`);
  const login = a.pos[1]?.replace(/^@/, "");
  if (login) {
    requestFrom({ ...prCtx(c, gh), log: c.log }, c.actor, ref, login);
    return out(`Requested ${login}'s review on ${prKey(ref)}.`);
  }
  const p = requestMine({ ...prCtx(c, gh), log: c.log }, c.actor, ref);
  const then = c.cfg.prReviews === "off" ? "Radar only watches it (prReviews is off)" : "Radar drafts a review at its next read";
  return out(`Requested your review on ${prKey(p)} (${p.title}). ${then}.`);
}

export default defineCommand({
  name: "pr request-review",
  help: "radar pr request-review [<o/r#n>] [<login>]   request your review on someone else's PR that no person is reviewing yet, so Radar drafts one; with a login, theirs, on any open PR; with no PR, list the ones nobody is reviewing",
  context: PR_CONTEXT,
  run: (c, a) => requestReview(c, a),
});
