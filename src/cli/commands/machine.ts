// `radar machine`: worker machines (src/machines/, src/node/; docs/plans/machines.md). On its own it lists them; its
// verbs are in machine/.
import { UsageError } from "../args.ts";
import { defineCommand, runIn } from "../command.ts";
import list from "./machine/list.ts";

export default defineCommand({
  name: "machine",
  aliases: ["machines"],
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    if (!a.pos[0]) return runIn(list, c, a);
    throw new UsageError(
      "radar machine add <name> | remove <name> | set <name> --pool <repo>=<n> | --step <repo>.<step>=<command> | recheck <name> [<repo>] | list",
    );
  },
});
