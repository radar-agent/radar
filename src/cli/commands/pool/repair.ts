// `radar pool repair <repo> <n> [--save]`: mark a broken slot usable again once it's clean and can switch branches, or
// give back a slot still leased to a ticket nothing runs in any more.
import { repairSlot } from "../../../pool/pool.ts";
import { bool, need, needInt } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { poolCtx } from "../../context.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "pool repair",
  help: `radar pool repair <repo> <n> [--save]   mark a broken slot usable again once it's clean, ending a merge, rebase,
                              cherry-pick or revert left in progress; --save first keeps what it holds uncommitted on
                              refs/radar/salvage/slot-<repo>-<n>/<time>, then cleans it. A slot still leased to a
                              ticket nothing runs in (its run stopped and its agent is gone) is given back, its
                              uncommitted work saved as a commit on the ticket's branch`,
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const [repo, n] = a.pos;
    const s = repairSlot(poolCtx(c), need(repo, "repo"), needInt(n, "slot"), { save: bool(a, "save") });
    if (s.released)
      return out(
        `slot-${s.idx} is ${s.state}: given back from ${s.released.ticket}, which nothing ran in it any more${s.released.wip ? `; its uncommitted work is ${s.released.wip} on its branch` : ""}`,
      );
    return out(
      `slot-${s.idx} is ${s.state}${s.saved ? `; what it held is saved at ${s.saved} (git log -p ${s.saved}, or cherry-pick it onto a branch)` : ""}`,
    );
  },
});
