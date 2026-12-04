// `radar trunk`: on its own, its verbs (trunk/; every way a trunk moves, src/pool/trunk.ts).
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "trunk",
  aliases: ["trunks"],
  context: { proc: "cli", console: "info" },
  run: () => {
    throw new UsageError(
      "radar trunk create|status|land|land-branch|pull-fast-forward|push-fast-forward|open-pr|rebase-onto-base|push-rebased|adopt|assign (radar help)",
    );
  },
});
