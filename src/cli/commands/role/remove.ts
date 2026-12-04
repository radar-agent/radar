// `radar role remove <name>`: remove your copy: a built-in role goes back to Radar's, one of yours is gone.
import { removeRole } from "../../../roles/edit.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { ROLE_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "role remove",
  aliases: ["role rm", "role reset"],
  help: "radar role remove <name>       remove your copy: a built-in role goes back to Radar's, one of yours is gone",
  context: ROLE_CONTEXT,
  run: (c, a) => out(removeRole(c.db, c.home, c.actor, need(a.pos[0], "a role"))),
});
