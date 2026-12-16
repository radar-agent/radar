// `radar pr resolve <thread>`: mark a review thread resolved.
import { resolveThread } from "../../../prs/prs.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { acting, PR_CONTEXT, prCtx } from "./shared.ts";

export default defineCommand({
  name: "pr resolve",
  context: PR_CONTEXT,
  run: (c, a) => {
    resolveThread(prCtx(c), c.actor, acting(c, a), need(a.pos[0], "the thread id"));
    return out("resolved");
  },
});
