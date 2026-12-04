// `radar work <id> --epoch N`: run a ticket's worker (the conductor starts it in a tab; src/conductor/worker.ts).
import { runWorker } from "../../conductor/worker-api.ts";
import { flag, need, needInt } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "work",
  hidden: true,
  context: { proc: "worker", console: "info" },
  run: async (c, a) => await runWorker(c, need(a.pos[0], "ticket id"), needInt(flag(a, "epoch"), "--epoch")),
});
