// `radar forge`: the git hosts Radar opens and follows pull requests on, besides github.com (src/forge/). On its own it
// lists them; its verbs are in forge/.
import { UsageError } from "../args.ts";
import { defineCommand, runIn } from "../command.ts";
import list from "./forge/list.ts";
import { FORGE_CONTEXT, forgeErrors, hostArg } from "./forge/shared.ts";

export default defineCommand({
  name: "forge",
  aliases: ["forges"],
  context: FORGE_CONTEXT,
  run: (c, a) => {
    if (!a.pos[0]) return runIn(list, c, a);
    forgeErrors(() => hostArg(a.pos[1]));
    throw new UsageError("radar forge list | add <host> --kind … | test <host> | hook <host> | remove <host>");
  },
});
