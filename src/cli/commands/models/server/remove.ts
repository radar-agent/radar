// `radar models server remove <id>`: take a server's models out of pi's models.json.
import { removeServer } from "../../../../harness/offers.ts";
import { need } from "../../../args.ts";
import { defineCommand } from "../../../command.ts";
import { out } from "../../../output.ts";
import { MODELS_CONTEXT } from "../shared.ts";

export default defineCommand({
  name: "models server remove",
  context: MODELS_CONTEXT,
  run: (_c, a) => {
    removeServer(need(a.pos[0], "server id"));
    return out(`Removed ${a.pos[0]} from pi's models.json.`);
  },
});
