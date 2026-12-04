// `radar draft`: on its own, how to use its verbs (draft/finish.ts, draft/discard.ts).
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "draft",
  context: { proc: "cli", console: "info" },
  run: () => {
    throw new UsageError("radar draft finish|discard <id>");
  },
});
