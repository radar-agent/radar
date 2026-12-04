// `radar node`: this machine as a worker machine for a hub (src/node/node.ts). Its verbs are in node/.
import { UsageError } from "../args.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "node",
  context: { proc: "node", console: "info" },
  run: () => {
    throw new UsageError("radar node join <code> | run | status");
  },
});
