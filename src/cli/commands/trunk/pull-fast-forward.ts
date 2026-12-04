// `radar trunk pull-fast-forward <trunk>`: the remote's trunk into this one, fast-forward only.
import { pullFastForward } from "../../../pool/trunk.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk pull-fast-forward",
  help: "radar trunk pull-fast-forward <trunk>                     the remote's trunk into this one, fast-forward only",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const arg = a.pos[0];
    const r = pullFastForward(c, need(arg, "the trunk"), flag(a, "repo"));
    return out(
      r.from === r.to
        ? `${arg} already has everything the remote's has.`
        : `${arg}: ${r.from.slice(0, 9)} → ${r.to.slice(0, 9)} (fast-forward).`,
    );
  },
});
