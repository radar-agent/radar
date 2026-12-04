// `radar node finish-run <ticket> --epoch N --end <file> [--keep]`: the hub finishing a worker machine's run when it
// ends (src/node/finish.ts).
import { readFileSync, rmSync } from "node:fs";
import type { RunEnd } from "../../../conductor/worker-api.ts";
import { finishRemote } from "../../../node/finish.ts";
import { bool, flag, need, needInt } from "../../args.ts";
import { defineCommand } from "../../command.ts";

export default defineCommand({
  name: "node finish-run",
  hidden: true,
  context: { proc: "hub", console: "info" },
  run: (c, a) => {
    const file = need(flag(a, "end"), "--end <file>");
    const end = JSON.parse(readFileSync(file, "utf8")) as RunEnd & { quick: boolean };
    try {
      finishRemote(c, need(a.pos[0], "ticket id"), needInt(flag(a, "epoch"), "--epoch"), end);
    } finally {
      if (!bool(a, "keep")) rmSync(file, { force: true });
    }
    return 0;
  },
});
