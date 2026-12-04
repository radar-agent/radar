// `radar pr resolve <thread>`: mark a review thread resolved.
import { resolveThread } from "../../../github/prs.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, prCtx, scoped } from "./shared.ts";

export default defineCommand({
  name: "pr resolve",
  context: PR_CONTEXT,
  run: (c, a) => {
    resolveThread(prCtx(c), c.actor, scoped(c, a), need(a.pos[0], "the thread id"));
    return out("resolved");
  },
});
