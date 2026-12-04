// `radar identity restore <#>`: put back what a change replaced.
import { restoreIdentity } from "../../../identity/identity.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "identity restore",
  context: { proc: "cli", console: "info" },
  run: (c, a) => out(restoreIdentity(c.db, c.home, c.actor, Number(need(a.pos[0], "change number (radar identity history)")))),
});
