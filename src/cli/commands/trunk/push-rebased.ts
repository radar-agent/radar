// `radar trunk push-rebased <trunk> [--ask <id>]`: rebase-onto-base, then force-push with a lease (rewrites).
import { pushRebased } from "../../../pool/trunk.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk push-rebased",
  help: "radar trunk push-rebased <trunk> [--ask <id>]             rebase-onto-base, then force-push with a lease (rewrites)",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const arg = a.pos[0];
    const repo = flag(a, "repo");
    const r = pushRebased(c, need(arg, "the trunk"), {
      ...(repo ? { repo } : {}),
      ...(flag(a, "ask") ? { ask: flag(a, "ask") as string } : {}),
    });
    return out(`${arg} rebased and pushed with a lease: ${r.from?.slice(0, 9) ?? "(new)"} → ${r.to.slice(0, 9)}; the local trunk matches.`);
  },
});
