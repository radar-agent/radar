// `radar rule`: on its own, how to use its one verb (rule/depart.ts).
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "rule",
  context: { proc: "cli", console: "off" },
  run: () => {
    throw new UsageError('radar rule depart <rule id> --why "<why breaking it serves the person better here>"');
  },
});
