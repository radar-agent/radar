// `radar flag`: on its own, how to use its verbs (flag/accept.ts, flag/reject.ts).
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "flag",
  context: { proc: "cli", console: "info" },
  run: () => {
    throw new UsageError("radar flag accept|reject <n>");
  },
});
