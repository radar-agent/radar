// `radar stream`: workstreams. On its own it lists them; its verbs are in stream/.
import { UsageError } from "../args.ts";
import { defineCommand, runIn } from "../command.ts";
import list from "./stream/list.ts";

export default defineCommand({
  name: "stream",
  aliases: ["streams"],
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    if (!a.pos[0]) return runIn(list, c, a);
    throw new UsageError("radar stream [ls] | new <name> … | set <name> … | hold <name> --why … | resume <name> | rm <name> (radar help)");
  },
});
