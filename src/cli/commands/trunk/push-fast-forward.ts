// `radar trunk push-fast-forward <trunk>`: this trunk to the remote, only if the remote is behind.
import { pushFastForward } from "../../../pool/trunk.ts";
import { flag, need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "trunk push-fast-forward",
  help: "radar trunk push-fast-forward <trunk>                     this trunk to the remote, only if the remote is behind",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const arg = a.pos[0];
    const r = pushFastForward(c, need(arg, "the trunk"), flag(a, "repo"));
    return out(
      r.pushed
        ? `${arg} pushed: ${r.from?.slice(0, 9) ?? "(new)"} → ${r.to.slice(0, 9)} (fast-forward).`
        : `${arg}: the remote already has it.`,
    );
  },
});
