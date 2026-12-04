// `radar repo`: friendly names over the repo resource. On its own it lists them; its verbs are in repo/.
import { UsageError } from "../args.ts";
import { defineCommand, runIn } from "../command.ts";
import list from "./repo/list.ts";

export default defineCommand({
  name: "repo",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    if (!a.pos[0]) return runIn(list, c, a);
    throw new UsageError("radar repo add|list|show|set|lane|step|services|remove");
  },
});
