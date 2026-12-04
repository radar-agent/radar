// `radar voice`: on its own, its verbs (voice/; src/voices/voices.ts).
import { need, UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "voice",
  context: { proc: "cli", console: "info" },
  run: (_c, a) => {
    need(a.pos[1], "voice name");
    throw new UsageError("radar voice describe|learn|tune|show <name> …");
  },
});
