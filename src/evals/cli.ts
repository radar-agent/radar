// The evals module's commands: `radar eval scorecard` (production runs per role × task type × configuration). They go
// at the end of `radar help`'s agents section.
import { bool, flag, sinceFlag, UsageError } from "../cli/args.ts";
import { defineCommand } from "../cli/command.ts";
import { out } from "../cli/output.ts";
import { local } from "../lib/time.ts";
import { scorecard, scorecardText } from "./scorecard.ts";

export const evalScorecard = defineCommand({
  name: "eval scorecard",
  group: "agents",
  help: "radar eval scorecard [--role coder] [--since 30d|all]   how each configuration did on real work, per role and task type",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const s = flag(a, "since") ?? "30d";
    let from = 0;
    if (s !== "all") {
      try {
        from = sinceFlag(s);
      } catch {
        throw new UsageError("--since takes a duration (30d, 24h) or all");
      }
    }
    const rows = scorecard(c.db, from, { role: flag(a, "role") });
    if (bool(a, "json")) return out(JSON.stringify(rows, null, 2));
    return out(scorecardText(rows, s === "all" ? "the start" : local(from)));
  },
});
