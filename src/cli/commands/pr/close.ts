// `radar pr close --why "…"`: close the PR unmerged, saying why on it.
import { closePrNow } from "../../../github/prs.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, prCtx, scoped } from "./shared.ts";

export default defineCommand({
  name: "pr close",
  help: 'radar pr close --why "…"         close it unmerged, saying why on it (needs prPowers push-reply)',
  context: PR_CONTEXT,
  run: (c, a) => {
    closePrNow(prCtx(c), c.actor, scoped(c, a), need(flag(a, "why"), '--why "why it\'s closing, for the people on the PR"'));
    return out("closed (the reason is on the PR)");
  },
});
