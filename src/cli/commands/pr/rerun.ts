// `radar pr rerun`: re-run the PR's failed CI runs once.
import { rerunFailed } from "../../../github/prs.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, prCtx, scoped } from "./shared.ts";

export default defineCommand({
  name: "pr rerun",
  help: 'radar pr rerun                   re-run the failed CI runs once      radar pr skip <item> --why "<reason>"',
  context: PR_CONTEXT,
  run: (c, a) => out(`re-running ${rerunFailed(prCtx(c), c.actor, scoped(c, a)).join(", ")}`),
});
