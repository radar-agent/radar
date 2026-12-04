// `radar pr label --add L [--remove L]`: add or remove the PR's labels.
import { labelPr } from "../../../github/prs.ts";
import { flags } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { PR_CONTEXT, prCtx, scoped } from "./shared.ts";

export default defineCommand({
  name: "pr label",
  help: "radar pr label --add L [--remove L]   add or remove labels (one that starts CI, like run-cypress; needs prPowers push-reply)",
  context: PR_CONTEXT,
  run: (c, a) => {
    const row = scoped(c, a);
    const o = { add: flags(a, "add"), remove: flags(a, "remove") };
    labelPr(prCtx(c), c.actor, row, o);
    return out(`${row.key}: ${[...o.add.map((l) => `+${l}`), ...o.remove.map((l) => `-${l}`)].join(" ")}`);
  },
});
