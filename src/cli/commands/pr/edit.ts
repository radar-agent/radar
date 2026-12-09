// `radar pr edit --title "…" [--body "…"|--file f]`: change the PR's title or description.
import { readFileSync } from "node:fs";
import { editPrNow } from "../../../prs/prs.ts";
import { flag, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { mediaBase, PR_CONTEXT, prCtx, scoped } from "./shared.ts";

export default defineCommand({
  name: "pr edit",
  context: PR_CONTEXT,
  run: (c, a) => {
    const body = flag(a, "file") ? readFileSync(flag(a, "file") as string, "utf8") : flag(a, "body");
    const title = flag(a, "title");
    if (title === undefined && body === undefined) throw new UsageError('radar pr edit --title "…" and/or --body "…" (or --file f)');
    editPrNow(
      prCtx(c),
      c.actor,
      scoped(c, a),
      { ...(title !== undefined ? { title } : {}), ...(body !== undefined ? { body } : {}) },
      mediaBase(a),
    );
    return out("updated");
  },
});
