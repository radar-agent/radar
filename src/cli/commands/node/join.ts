// `radar node join <code>`: (on the worker machine) pair with the hub the code names.
import { join_ } from "../../../node/node.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "node join",
  help: "radar node join <code>         (on the worker machine) pair with the hub the code names",
  context: { proc: "node", console: "info" },
  run: async (c, a) => {
    const conf = await join_(c.home, need(a.pos[0], "the join code (radar machine add <name> on the hub prints it)"));
    return out(`Joined ${conf.hub} as ${conf.machine}. Now: radar node run`);
  },
});
