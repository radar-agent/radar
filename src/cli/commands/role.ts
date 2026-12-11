// `radar role`: the kinds of agent Radar runs (src/roles/). On its own it lists them; its verbs are in role/. The lead
// runs these when you ask; what widens a role waits for your yes (src/roles/edit.ts, grant.ts).
import { UsageError } from "../args.ts";
import { defineCommand, runIn } from "../command.ts";
import list from "./role/list.ts";
import { ROLE_CONTEXT } from "./role/shared.ts";

export default defineCommand({
  name: "role",
  aliases: ["roles"],
  context: ROLE_CONTEXT,
  run: (c, a) => {
    if (!a.pos[0]) return runIn(list, c, a);
    throw new UsageError("radar role list|show|new|set|remove|history|restore");
  },
});
