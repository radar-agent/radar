// `radar pr comment "<text>" | --file f`: a comment on the PR (needs prPowers push-reply). Markdown links to local
// screenshots and recordings are uploaded to the repo (src/forge/media.ts).
import { readFileSync } from "node:fs";
import { commentPr } from "../../../prs/prs.ts";
import { flag, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { mediaBase, PR_CONTEXT, prCtx, scoped } from "./shared.ts";

export default defineCommand({
  name: "pr comment",
  text: { pos: 0 },
  context: PR_CONTEXT,
  run: (c, a) => {
    const f = flag(a, "file");
    const text = f ? readFileSync(f, "utf8") : a.pos.filter(Boolean).join(" ");
    if (!text.trim()) throw new UsageError('say something: radar pr comment "<text>" (or --file f)');
    commentPr(prCtx(c), c.actor, scoped(c, a), text, mediaBase(a));
    return out("commented");
  },
});
