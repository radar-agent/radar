// `radar pr rerequest [<o/r#n>] [<login>]`: ask a reviewer (by default everyone whose latest review requests changes)
// to review the PR again, with a comment listing what changed since their review (needs prPowers push-reply).
import * as prs from "../../../data/tables/prs.ts";
import { parsePrRef, prKey } from "../../../forge/forge.ts";
import { PrError, scopedPr } from "../../../prs/prs.ts";
import { rerequestReview } from "../../../prs/rerequest.ts";
import { flag } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import type { Ctx } from "../../context.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, prCtx } from "./shared.ts";

/** What `radar pr rerequest`'s words name: the PR (`owner/repo#n`, its URL, or its number alone, `42` or `#42`),
 *  then the reviewer's login. A number alone is the PR's; a login that is all digits is written `@1234`. */
export function rerequestArgs(pos: string[], pr?: string): { pr: string | number | null; login: string | null } {
  const [first, second] = pos;
  if (pr) return { pr, login: first ?? null };
  if (first && parsePrRef(first)) return { pr: first, login: second ?? null };
  if (first && /^#?\d+$/.test(first)) return { pr: Number(first.replace(/^#/, "")), login: second ?? null };
  return { pr: null, login: first ?? null };
}

/** The key of the PR a number names: the worker's own PR when it has that number, else the one PR Radar follows with
 *  it. Refuses a number that names no PR, or several in different repos. */
function prByNumber(c: Ctx, n: number): string {
  const own = process.env.RADAR_TICKET ? prs.find(c.db, { ticket: process.env.RADAR_TICKET }) : null;
  if (own?.key.endsWith(`#${n}`)) return own.key;
  const found = prs.list(c.db, {}).filter((r) => r.key.endsWith(`#${n}`));
  if (found.length === 1) return (found[0] as { key: string }).key;
  throw new PrError(
    found.length
      ? `#${n} is a PR in several repos (${found.map((r) => r.key).join(", ")}): name it owner/repo#${n}`
      : `Radar follows no PR #${n}: name it owner/repo#${n}`,
  );
}

export default defineCommand({
  name: "pr rerequest",
  help: "radar pr rerequest [<o/r#n>|<n>] [<login>]   ask a reviewer to look again (default: everyone who requested changes), with a comment listing what changed",
  context: PR_CONTEXT,
  run: (c, a) => {
    const args = rerequestArgs(a.pos, flag(a, "pr"));
    let key: string | null = null;
    if (typeof args.pr === "number") key = prByNumber(c, args.pr);
    else if (args.pr) {
      const ref = parsePrRef(args.pr);
      if (!ref) throw new PrError("a PR: owner/repo#n, its URL, or its number");
      key = prKey(ref);
    }
    // A worker acts only on its own ticket's PR; the lead and the person name any.
    const row = scopedPr(c.db, { ticket: process.env.RADAR_TICKET ?? null, pr: key, actor: c.actor });
    const who = rerequestReview(prCtx(c), c.actor, row, args.login ? [args.login.replace(/^@/, "")] : null);
    return out(`${row.key}: asked ${who.join(", ")} to review again, with a comment listing what changed`);
  },
});
