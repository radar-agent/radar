// `radar role restore <change>`: put back what a change to a role replaced.
import { restoreRole } from "../../../roles/edit.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { ROLE_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "role restore",
  help: "radar role restore <change>    put back what a change replaced",
  context: ROLE_CONTEXT,
  run: (c, a) => out(restoreRole(c.db, c.home, c.actor, Number(need(a.pos[0], "a change number (radar role history)").replace(/^#/, "")))),
});
