// `radar eval`: on its own, a pointer to its verbs (eval/sycophancy.ts here; modules add others, such as
// src/invariants/cli.ts's).
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "eval",
  context: { proc: "cli", console: "info" },
  run: () => {
    throw new UsageError("radar eval <what> (radar help lists them)");
  },
});
