// `radar stream rm <name>`: its tickets go back to General, its checkouts as they free up.
import { perform } from "../../../resources/registry.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "stream rm",
  aliases: ["stream remove"],
  help: "radar stream rm <name>        its tickets go back to General, its checkouts as they free up",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = a.pos[0];
    perform(c, "stream", "delete", { id: need(name, "stream name") });
    return out(
      `removed stream ${name}: its tickets are General's (or another stream's that matches them), and its checkouts become General's as they free up`,
    );
  },
});
