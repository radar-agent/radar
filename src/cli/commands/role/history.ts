// `radar role history [<name>]`: what changed in the roles, newest first.
import { local } from "../../../lib/time.ts";
import { roleHistory } from "../../../roles/edit.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";
import { ROLE_CONTEXT } from "./shared.ts";

export default defineCommand({
  name: "role history",
  help: "radar role history [<name>]    what changed, newest first",
  context: ROLE_CONTEXT,
  run: (c, a) => {
    const name = a.pos[0];
    const h = roleHistory(c.db, name);
    return out(
      h.length
        ? h.map((x) => `#${x.seq}  ${local(x.at)}  ${x.role.padEnd(14)} ${x.what}  (${x.actor})`).join("\n")
        : `No changes${name ? ` to ${name}` : ""} yet.`,
    );
  },
});
