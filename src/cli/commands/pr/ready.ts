// `radar pr ready`: mark a draft PR ready for review.
import { readyPrNow } from "../../../prs/prs.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { acting, PR_CONTEXT, prCtx } from "./shared.ts";

export default defineCommand({
  name: "pr ready",
  help: 'radar pr ready                   mark a draft ready for review      radar pr edit --title "…" [--body "…"|--file f]',
  context: PR_CONTEXT,
  run: (c, a) => {
    readyPrNow(prCtx(c), c.actor, acting(c, a));
    return out("marked ready for review");
  },
});
