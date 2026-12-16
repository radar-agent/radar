// `radar pr review --event COMMENT|REQUEST_CHANGES|APPROVE --body "…" [--comment "path:line: text"]...`: a review on
// the PR (an approval is always a draft the person posts).
import { readFileSync } from "node:fs";
import { submitReview } from "../../../prs/prs.ts";
import { flag, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { acting, mediaBase, PR_CONTEXT, prCtx } from "./shared.ts";

export default defineCommand({
  name: "pr review",
  text: { flags: ["comment"] },
  help: 'radar pr review --event COMMENT|REQUEST_CHANGES|APPROVE --body "…" [--comment "path:line: text"]...',
  context: PR_CONTEXT,
  run: (c, a) => {
    const event = (flag(a, "event") ?? "COMMENT").toUpperCase();
    if (event !== "COMMENT" && event !== "REQUEST_CHANGES" && event !== "APPROVE")
      throw new UsageError("--event COMMENT, REQUEST_CHANGES or APPROVE (an approval is always a draft the person posts)");
    const body = flag(a, "file")
      ? readFileSync(flag(a, "file") as string, "utf8")
      : need(flag(a, "body"), '--body "the review" (or --file f)');
    const comments = (a.flags.get("comment") ?? []).map((raw) => {
      const m = /^(.+?):(\d+):\s*([\s\S]+)$/.exec(raw);
      if (!m) throw new UsageError(`--comment "path:line: text" (got ${raw.slice(0, 40)})`);
      return { path: m[1] as string, line: Number(m[2]), body: m[3] as string };
    });
    return out(submitReview(prCtx(c), c.actor, acting(c, a), { event, body, comments }, mediaBase(a)));
  },
});
