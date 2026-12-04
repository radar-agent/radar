// `radar repo lane`: an old spelling. Lanes became workstreams (2026-12): a stream holds checkouts in any repo, and
// workers too.
import { UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";

export default defineCommand({
  name: "repo lane",
  hidden: true,
  context: { proc: "cli", console: "info" },
  run: (_c, a) => {
    throw new UsageError(
      `lanes are workstreams now: radar stream new <name> --checkouts ${a.pos[0] ?? "<repo>"}=N [--title-match "regex"] [--land local]; radar stream lists them`,
    );
  },
});
