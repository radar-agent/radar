// `radar machine remove <name>`: forget it: its token stops working, and nothing new is handed to it.
import { revokeMachine } from "../../../machines/trust.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "machine remove",
  help: "radar machine remove <name>    forget it: its token stops working, and nothing new is handed to it",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = a.pos[0];
    revokeMachine(c.db, c.actor, need(name, "machine name"));
    return out(
      `${name} is removed: its token no longer works and nothing new goes to it. Work it holds comes back when its lease runs out.`,
    );
  },
});
