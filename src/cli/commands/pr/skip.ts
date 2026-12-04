// `radar pr skip <item> --why "<reason>"`: an item of the PR's brief that won't come back to a worker.
import { dispose } from "../../../github/prs.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, scoped } from "./shared.ts";

export default defineCommand({
  name: "pr skip",
  context: PR_CONTEXT,
  run: (c, a) => {
    const arg = a.pos[0];
    const row = scoped(c, a);
    const why = need(flag(a, "why"), "--why: the reason, for whoever looks next");
    dispose(c.db, row.key, need(arg, "the item key from the brief (e.g. thread:…, check:…)"), "skipped", why);
    return out(`${arg} won't come back to a worker: ${why}`);
  },
});
