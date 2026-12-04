// `radar pool shrink <repo> <n>`: move slots above n to trash.
import { shrink } from "../../../pool/pool.ts";
import { need, needInt } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { poolCtx } from "../../context.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "pool shrink",
  help: "radar pool shrink <repo> <n>  move slots above n to trash (then: radar trash empty)",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const [repo, n] = a.pos;
    const trashed = shrink(poolCtx(c), need(repo, "repo"), needInt(n, "size"));
    return out(trashed.length ? `moved ${trashed.length} slot(s) to trash; run radar trash empty to delete them` : "nothing to shrink");
  },
});
