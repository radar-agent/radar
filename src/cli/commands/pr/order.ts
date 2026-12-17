// `radar pr order <owner/repo> [--base B] [--author me|<login>|all] [--json]`: the order to merge a repo's open PRs in, by
// test-merging them in its clone (src/prs/order.ts). Reads Radar's last read; no request to the git host's API.
import { local } from "../../../lib/time.ts";
import { mergeOrder, orderText } from "../../../prs/order.ts";
import { listPrs, PrError, prStatus, repoSlugs } from "../../../prs/prs.ts";
import { type Args, bool, flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import type { Ctx } from "../../context.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT } from "./shared.ts";

export function prOrder(c: Ctx, a: Args): number {
  const named = need(a.pos[0], "the repo: owner/repo, or Radar's name for it").toLowerCase();
  const hit = repoSlugs(c).find((x) => x.slug.toLowerCase() === named || x.r.name.toLowerCase() === named);
  if (!hit) throw new PrError(`${a.pos[0]} isn't one of Radar's repos (radar list repos)`);
  const author = (flag(a, "author") ?? "all").replace(/^@/, "").toLowerCase();
  const rows = listPrs(c.db, { open: true }).filter((r) => {
    if (`${r.owner}/${r.name}`.toLowerCase() !== hit.slug.toLowerCase()) return false;
    const s = prStatus(r);
    if (author === "all" || !s) return true;
    // Radar's own PRs are the person's account's; `viewer` is missing on a review's read.
    const by = s.snap.author.toLowerCase();
    return author === "me" ? (s.viewer ? by === s.viewer.toLowerCase() : r.kind === "ours" && !r.adopted_by) : by === author;
  });
  const base = flag(a, "base") ?? (hit.r.base || "main");
  const o = mergeOrder(rows, hit.r, base);
  if (bool(a, "json")) return out(JSON.stringify(o, null, 2));
  if (o.readAt === null)
    return out(`Radar follows no open PRs into ${base} on ${hit.slug}${author === "all" ? "" : ` by ${author}`} (radar pr list).`);
  return out(
    `${orderText(o)}\n\nOnly PRs Radar follows, as last read ${local(o.readAt)}. Clean merges can still break each other: run the checks once they're in.`,
  );
}

export default defineCommand({
  name: "pr order",
  help: "radar pr order <owner/repo> [--base B] [--author me|<login>|all] [--json]   the order to merge its open PRs in: ready ones test-merged one after another, what needs a rebase after which, what needs approval, what's blocked",
  context: PR_CONTEXT,
  run: prOrder,
});
