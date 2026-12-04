// `radar pr comment "<text>" | --file f`: a comment on the PR (needs prPowers push-reply).
import { readFileSync } from "node:fs";
import { forgeFor } from "../../../forge/router.ts";
import { ownPr, PrError } from "../../../github/prs.ts";
import { flag, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, scoped } from "./shared.ts";

export default defineCommand({
  name: "pr comment",
  context: PR_CONTEXT,
  run: (c, a) => {
    const gh = forgeFor(c);
    const row = scoped(c, a);
    ownPr(row);
    if (c.cfg.prPowers !== "push-reply") throw new PrError(`Radar isn't allowed to comment on PRs (prPowers is ${c.cfg.prPowers})`);
    const f = flag(a, "file");
    const text = f ? readFileSync(f, "utf8") : a.pos.filter(Boolean).join(" ");
    if (!text.trim()) throw new UsageError('say something: radar pr reply <thread> "<text>" (or --file f)');
    gh.comment(row.node_id as string, text);
    return out("commented");
  },
});
