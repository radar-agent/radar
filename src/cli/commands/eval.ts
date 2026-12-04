// `radar eval`: on its own, its verbs (eval/sycophancy.ts, eval/invariants.ts, eval/ack.ts).
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "eval",
  context: { proc: "cli", console: "info" },
  run: () => {
    throw new UsageError("radar eval sycophancy | invariants | ack");
  },
});
