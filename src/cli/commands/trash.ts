// `radar trash`: on its own, how to use its one verb (trash/empty.ts).
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "trash",
  context: null,
  run: () => {
    throw new UsageError("radar trash empty");
  },
});
