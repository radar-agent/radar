// `radar node finish-run <ticket> --epoch N --end <file> [--keep] [--here]`: the hub finishing a worker machine's run
// when it ends (src/node/finish.ts); with --here, a worker on this machine finishing its own run in its checkout on the
// code on disk, when the code changed since it started (LocalWorkerApi.finish).
import { readFileSync, rmSync } from "node:fs";
import { finishRun } from "../../../conductor/worker.ts";
import type { RunEnd } from "../../../conductor/worker-api.ts";
import { finishRemote } from "../../../node/finish.ts";
import { heartbeat } from "../../../tasks/tickets.ts";
import { bool, flag, need, needInt } from "../../args.ts";
import { defineCommand } from "../../command.ts";

export default defineCommand({
  name: "node finish-run",
  hidden: true,
  context: { proc: "hub", console: "info" },
  run: (c, a) => {
    const file = need(flag(a, "end"), "--end <file>");
    const end = JSON.parse(readFileSync(file, "utf8")) as RunEnd & { quick: boolean };
    const id = need(a.pos[0], "ticket id");
    const epoch = needInt(flag(a, "epoch"), "--epoch");
    try {
      if (bool(a, "here"))
        finishRun(c, id, epoch, end, (ms) => {
          try {
            heartbeat(c.db, id, epoch, ms ?? c.cfg.leaseMs);
          } catch {}
        });
      else finishRemote(c, id, epoch, end);
    } finally {
      if (!bool(a, "keep")) rmSync(file, { force: true });
    }
    return 0;
  },
});
