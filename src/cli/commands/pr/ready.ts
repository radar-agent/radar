// `radar pr ready`: mark a draft PR ready for review.
import { readyPrNow } from "../../../github/prs.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, prCtx, scoped } from "./shared.ts";

export default defineCommand({
  name: "pr ready",
  help: 'radar pr ready                   mark a draft ready for review      radar pr edit --title "…" [--body "…"|--file f]',
  context: PR_CONTEXT,
  run: (c, a) => {
    readyPrNow(prCtx(c), c.actor, scoped(c, a));
    return out("marked ready for review");
  },
});
