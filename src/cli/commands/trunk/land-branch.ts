// `radar trunk land-branch <branch> --onto <trunk>`: land any branch on a trunk (no live ticket).
import { landBranch } from "../../../pool/trunk.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk land-branch",
  help: "radar trunk land-branch <branch> --onto <trunk>           the same for any branch (no live ticket)",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const arg = a.pos[0];
    const r = landBranch(c, need(arg, "the branch"), need(flag(a, "onto"), "--onto <trunk>"), flag(a, "repo"));
    return out(`${arg} landed on ${r.onto}: ${r.commits.length} commit(s), ${r.from.slice(0, 9)} → ${r.to.slice(0, 9)}. Not pushed.`);
  },
});
