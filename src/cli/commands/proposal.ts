// `radar proposal`: on its own, how to use its verbs (proposal/accept.ts, proposal/reject.ts).
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "proposal",
  context: { proc: "cli", console: "off" },
  run: () => {
    throw new UsageError('radar proposal accept <id> --why "…" [--brief "<the revised brief>"] | reject <id> --why "…"');
  },
});
