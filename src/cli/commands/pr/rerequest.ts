// `radar pr rerequest [<o/r#n>] [<login>]`: ask a reviewer (by default everyone whose latest review requests changes)
// to review the PR again, with a comment listing what changed since their review (needs prPowers push-reply).
import { parsePrRef, prKey } from "../../../forge/forge.ts";
import { PrError, scopedPr } from "../../../prs/prs.ts";
import { rerequestReview } from "../../../prs/rerequest.ts";
import { flag } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, prCtx } from "./shared.ts";

export default defineCommand({
  name: "pr rerequest",
  help: "radar pr rerequest [<o/r#n>] [<login>]   ask a reviewer to look again (default: everyone who requested changes), with a comment listing what changed",
  context: PR_CONTEXT,
  run: (c, a) => {
    const [first, second] = a.pos;
    const named = flag(a, "pr") ?? (first && parsePrRef(first) ? first : undefined);
    const login = named === first ? second : first;
    const ref = named ? parsePrRef(named) : null;
    if (named && !ref) throw new PrError("a PR: owner/repo#n or its URL");
    // A worker acts only on its own ticket's PR; the lead and the person name any.
    const row = scopedPr(c.db, { ticket: process.env.RADAR_TICKET ?? null, pr: ref ? prKey(ref) : null, actor: c.actor });
    const who = rerequestReview(prCtx(c), c.actor, row, login ? [login.replace(/^@/, "")] : null);
    return out(`${row.key}: asked ${who.join(", ")} to review again, with a comment listing what changed`);
  },
});
